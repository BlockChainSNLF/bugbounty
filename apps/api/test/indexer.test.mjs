import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { applyChunk } from "../dist/indexer/indexer.service.js";
import { MANAGER, REGISTRY, baseEvents, event, freshDatabase, hoursFromNow } from "./helpers.mjs";

const COMPANY = "0x1000000000000000000000000000000000000001";
const HUNTER = "0x2000000000000000000000000000000000000002";
const ARBITRATORS = [
  "0x3000000000000000000000000000000000000003",
  "0x3000000000000000000000000000000000000004",
  "0x3000000000000000000000000000000000000005",
];
const COMMITMENT = `0x${"ab".repeat(32)}`;
const REWARD = 10n ** 18n;
const FEE = 10n ** 16n;
const STAKE = ((REWARD + FEE) * 200n) / 10000n;

const PROJECTION_TABLES = [
  "contract_owners", "registry_params", "manager_params", "companies", "arbitrators",
  "bounties", "reports", "disputes", "dispute_votes", "credits", "treasury",
];

function scenario() {
  return [
    ...baseEvents({ companies: [COMPANY], arbitrators: ARBITRATORS }),
    event("registry", "BountyCreated", {
      bountyId: 1n, company: COMPANY, arbitrator: MANAGER, metadataHash: `0x${"11".repeat(32)}`,
      reward: REWARD, disputeFee: FEE, stakeBps: 200, disputeWindow: 259200, responseWindow: 604800,
    }),
    event("registry", "EscrowUpdated", { bountyId: 1n, escrow: (REWARD + FEE) * 2n, reserved: 0n }),
    event("registry", "ReportSubmitted", { reportId: 1n, bountyId: 1n, hunter: HUNTER, commitment: COMMITMENT, stake: STAKE, responseDeadline: 4102444800n }),
    event("registry", "EscrowUpdated", { bountyId: 1n, escrow: (REWARD + FEE) * 2n, reserved: REWARD + FEE }),
    event("registry", "ReportRejected", { reportId: 1n, bountyId: 1n, reasonHash: `0x${"22".repeat(32)}`, disputeDeadline: hoursFromNow(72) }),
    event("manager", "DisputeCreated", {
      disputeId: 1n, arbitrable: REGISTRY, reportId: 1n, hunter: HUNTER, company: COMPANY,
      evidenceHash: `0x${"33".repeat(32)}`, openedSeq: 3n, eligible: 3, quorum: 2, deadline: hoursFromNow(72), pot: FEE,
    }),
    event("registry", "ReportDisputed", { reportId: 1n, disputeId: 1n, round: 1 }),
    event("manager", "VoteCast", { disputeId: 1n, arbitrator: ARBITRATORS[0], upheld: true }),
    event("manager", "VoteCast", { disputeId: 1n, arbitrator: ARBITRATORS[1], upheld: true }),
    event("manager", "DisputeResolved", { disputeId: 1n, ruling: 1, upheld: 2, dismissed: 0 }),
    event("registry", "ReportAccepted", { reportId: 1n, bountyId: 1n, hunter: HUNTER, amount: REWARD + FEE + STAKE }),
    event("registry", "Credited", { account: HUNTER, amount: REWARD + FEE + STAKE, reason: 1 }),
    event("registry", "Ruled", { reportId: 1n, disputeId: 1n, ruling: 1, newStatus: 2, newDisputeDeadline: 0n }),
    event("manager", "Credited", { account: ARBITRATORS[0], amount: FEE / 2n, reason: 1 }),
    event("manager", "FeeClaimed", { disputeId: 1n, arbitrator: ARBITRATORS[0], amount: FEE / 2n }),
    event("registry", "Withdrawn", { account: HUNTER, amount: REWARD }),
  ];
}

async function snapshot(db) {
  const result = {};
  for (const table of PROJECTION_TABLES) {
    const rows = await db.query(`select * from ${table} order by 1, 2`);
    result[table] = rows.rows;
  }
  return JSON.parse(JSON.stringify(result));
}

describe("indexer", () => {
  let db;
  const events = scenario();
  const middle = Math.floor(events.length / 2);
  const firstBlock = 200n;

  before(async () => {
    db = await freshDatabase();
  });

  after(async () => {
    await db.onModuleDestroy();
  });

  it("projects a full dispute lifecycle", async () => {
    await applyChunk(db, events.slice(0, middle), firstBlock);
    await applyChunk(db, events.slice(middle), firstBlock + 1n);
    const report = await db.query("select status, rounds, dispute_id::text from reports where report_id = 1");
    assert.deepEqual(report.rows[0], { status: "ACCEPTED", rounds: 1, dispute_id: "1" });
    const dispute = await db.query("select ruling, upheld, dismissed from disputes where dispute_id = 1");
    assert.deepEqual(dispute.rows[0], { ruling: "UPHELD", upheld: 2, dismissed: 0 });
    const vote = await db.query("select fee_claimed from dispute_votes where arbitrator = $1", [ARBITRATORS[0]]);
    assert.equal(vote.rows[0].fee_claimed, true);
    const credit = await db.query("select amount::text from credits where contract = $1 and account = $2", [REGISTRY, HUNTER]);
    assert.equal(credit.rows[0].amount, (FEE + STAKE).toString());
    const state = await db.query("select last_block::text, status from indexer_state");
    assert.deepEqual(state.rows[0], { last_block: (firstBlock + 1n).toString(), status: "ok" });
  });

  it("replaying the same events from scratch produces an identical database", async () => {
    const first = await snapshot(db);
    await db.query(`truncate ${PROJECTION_TABLES.join(", ")}, chain_events, indexer_state`);
    await applyChunk(db, events, firstBlock + 1n);
    assert.deepEqual(await snapshot(db), first);
  });

  it("re-applying an already indexed chunk changes nothing", async () => {
    const before = await snapshot(db);
    await applyChunk(db, events, firstBlock + 1n);
    assert.deepEqual(await snapshot(db), before);
    const count = await db.query("select count(*)::int as count from chain_events");
    assert.equal(count.rows[0].count, events.length);
  });

  it("a chunk that fails halfway is rolled back and can be retried without duplicates", async () => {
    const company = "0x1000000000000000000000000000000000000009";
    const approved = event("registry", "CompanyApproved", { company });
    const broken = event("registry", "BountyCreated", { bountyId: 1n, company });
    const before = await snapshot(db);
    await assert.rejects(applyChunk(db, [approved, broken], firstBlock + 2n));
    assert.deepEqual(await snapshot(db), before);
    const stored = await db.query("select count(*)::int as count from chain_events where tx_hash = $1", [approved.txHash]);
    assert.equal(stored.rows[0].count, 0);

    await applyChunk(db, [approved], firstBlock + 2n);
    await applyChunk(db, [approved], firstBlock + 3n);
    const companies = await db.query("select approved from companies where address = $1", [company]);
    assert.deepEqual(companies.rows, [{ approved: true }]);
  });

  it("an event without a projection stops the indexer instead of being skipped", async () => {
    const unknown = event("registry", "SomethingNew", {});
    await assert.rejects(applyChunk(db, [unknown], firstBlock + 10n), /No projection/);
    const state = await db.query("select last_block::text from indexer_state");
    assert.equal(state.rows[0].last_block, (firstBlock + 3n).toString());
  });
});

describe("treasury", () => {
  let db;

  before(async () => {
    db = await freshDatabase();
  });

  after(async () => {
    await db.onModuleDestroy();
  });

  it("collects stakes from final rejections and dismissed disputes, minus withdrawals", async () => {
    const second = `0x${"cd".repeat(32)}`;
    await applyChunk(db, [
      ...baseEvents({ companies: [COMPANY], arbitrators: ARBITRATORS }),
      event("registry", "BountyCreated", {
        bountyId: 1n, company: COMPANY, arbitrator: MANAGER, metadataHash: `0x${"11".repeat(32)}`,
        reward: REWARD, disputeFee: FEE, stakeBps: 200, disputeWindow: 259200, responseWindow: 604800,
      }),
      event("registry", "ReportSubmitted", { reportId: 1n, bountyId: 1n, hunter: HUNTER, commitment: COMMITMENT, stake: STAKE, responseDeadline: 4102444800n }),
      event("registry", "ReportSubmitted", { reportId: 2n, bountyId: 1n, hunter: HUNTER, commitment: second, stake: STAKE, responseDeadline: 4102444800n }),
      event("registry", "RejectionFinalized", { reportId: 1n, stakeToTreasury: STAKE }),
      event("registry", "Ruled", { reportId: 2n, disputeId: 1n, ruling: 2, newStatus: 5, newDisputeDeadline: 0n }),
      event("registry", "TreasuryWithdrawn", { to: COMPANY, amount: STAKE / 2n }),
    ], 300n);
    const treasury = await db.query("select amount::text as amount from treasury where id = 1");
    assert.equal(treasury.rows[0].amount, (STAKE * 2n - STAKE / 2n).toString());
  });
});
