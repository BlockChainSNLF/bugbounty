import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { AuthService } from "../dist/auth/auth.service.js";
import { BountiesService } from "../dist/bounties/bounties.service.js";
import { DisputesService } from "../dist/disputes/disputes.service.js";
import { applyChunk } from "../dist/indexer/indexer.service.js";
import { ReportsService } from "../dist/reports/reports.service.js";
import { StorageService } from "../dist/storage/storage.service.js";
import { MANAGER, ORIGIN, REGISTRY, baseEvents, event, freshDatabase, hoursFromNow } from "./helpers.mjs";

const REWARD = 10n ** 18n;
const FEE = 10n ** 16n;
let cursor = 1000n;

function newAccount() {
  return privateKeyToAccount(generatePrivateKey());
}

async function login(auth, account) {
  const { message } = await auth.createNonce(account.address, ORIGIN);
  const signature = await account.signMessage({ message });
  const session = await auth.verify(account.address, signature);
  return { session, signature, header: `Bearer ${session.token}`, address: account.address.toLowerCase() };
}

async function rejects(promise, status) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.getStatus?.(), status, error.message);
    return true;
  });
}

async function chain(db, events) {
  cursor += 1n;
  await applyChunk(db, events, cursor);
}

describe("wallet login", () => {
  let db;
  let auth;

  before(async () => {
    db = await freshDatabase();
    auth = new AuthService(db);
  });

  after(async () => {
    await db.onModuleDestroy();
  });

  it("issues a SIWE message bound to the site, chain and nonce", async () => {
    const account = newAccount();
    const { nonce, message } = await auth.createNonce(account.address, ORIGIN);
    assert.match(message, /^localhost:3000 wants you to sign in with your Ethereum account:/);
    assert.match(message, new RegExp(`Nonce: ${nonce}`));
    assert.match(message, /Chain ID: 11155111/);
  });

  it("keeps sessions and pending nonces valid after a restart", async () => {
    const account = newAccount();
    const { header } = await login(auth, account);
    const restarted = new AuthService(db);
    assert.equal((await restarted.requireSession(header)).address, account.address.toLowerCase());

    const other = newAccount();
    const { message } = await auth.createNonce(other.address, ORIGIN);
    const signature = await other.signMessage({ message });
    assert.equal((await new AuthService(db).verify(other.address, signature)).address, other.address.toLowerCase());
  });

  it("rejects a replayed nonce and a signature from another wallet", async () => {
    const account = newAccount();
    const { signature } = await login(auth, account);
    await rejects(auth.verify(account.address, signature), 401);

    const victim = newAccount();
    const { message } = await auth.createNonce(victim.address, ORIGIN);
    await rejects(auth.verify(victim.address, await newAccount().signMessage({ message })), 401);
  });

  it("rejects expired and logged-out sessions", async () => {
    const expired = await login(auth, newAccount());
    await db.query("update auth_sessions set expires_at = now() - interval '1 second' where address = $1", [expired.address]);
    await rejects(auth.requireSession(expired.header), 401);

    const loggedOut = await login(auth, newAccount());
    await auth.logout(loggedOut.header);
    await rejects(auth.requireSession(loggedOut.header), 401);
  });

  it("never stores the session token in plain text", async () => {
    const { session, address } = await login(auth, newAccount());
    const stored = await db.query("select token_hash from auth_sessions where address = $1", [address]);
    assert.ok(stored.rows.every((row) => row.token_hash !== session.token));
  });

  it("reads roles from the indexed chain on every request", async () => {
    const user = await login(auth, newAccount());
    assert.equal((await auth.requireSession(user.header)).role, "hunter");
    await chain(db, [event("registry", "CompanyApproved", { company: user.address })]);
    assert.equal((await auth.requireRole(user.header, ["company"])).role, "company");
    await chain(db, [event("registry", "CompanyRevoked", { company: user.address })]);
    await rejects(auth.requireRole(user.header, ["company"]), 403);
    await chain(db, [event("manager", "ArbitratorAdded", { arbitrator: user.address, seq: 900n })]);
    assert.equal((await auth.requireSession(user.header)).role, "arbitrator");
  });

  it("the registry owner is the admin", async () => {
    const owner = await login(auth, newAccount());
    await chain(db, [event("registry", "OwnershipTransferred", { previousOwner: "0x0000000000000000000000000000000000000000", newOwner: owner.address })]);
    const session = await auth.requireRole(owner.header, ["admin"]);
    assert.equal(session.isAdmin, true);
  });
});

describe("permissions", () => {
  let db;
  let auth;
  let bounties;
  let reports;
  let disputes;
  let company;
  let otherCompany;
  let hunter;
  let lateArbitrator;
  const panel = [];
  let commitment;

  before(async () => {
    db = await freshDatabase();
    auth = new AuthService(db);
    bounties = new BountiesService(db);
    reports = new ReportsService(db, new StorageService());
    disputes = new DisputesService(db);

    company = await login(auth, newAccount());
    otherCompany = await login(auth, newAccount());
    hunter = await login(auth, newAccount());
    lateArbitrator = await login(auth, newAccount());
    for (let index = 0; index < 4; index += 1) panel.push(await login(auth, newAccount()));

    await chain(db, baseEvents({ companies: [company.address, otherCompany.address], arbitrators: panel.map((p) => p.address) }));
    const draft = await bounties.createDraft(await auth.requireSession(company.header), {
      title: "Payments API", description: "api.example.test", outOfScope: "", rewardWei: REWARD.toString(),
      responseWindowSeconds: 604800,
    });
    assert.deepEqual(draft.intent.args, [REWARD.toString(), "604800", draft.metadataHash]);
    await chain(db, [
      event("registry", "BountyCreated", {
        bountyId: 1n, company: company.address, arbitrator: MANAGER, metadataHash: draft.metadataHash,
        reward: REWARD, disputeFee: FEE, stakeBps: 200, disputeWindow: 259200, responseWindow: 604800,
      }),
      event("registry", "EscrowUpdated", { bountyId: 1n, escrow: (REWARD + FEE) * 3n, reserved: 0n }),
    ]);
    const report = await reports.createDraft(await auth.requireSession(hunter.header), {
      bountyId: "1", title: "IDOR on payouts", description: "Impact", poc: "Steps", attachments: [],
    });
    commitment = report.commitment;
    // submitReport carries the content hash; the contract derives the commitment from msg.sender.
    assert.equal(report.intent.functionName, "submitReport");
    assert.notEqual(report.intent.args[1], commitment);
    assert.match(report.intent.args[1], /^0x[0-9a-f]{64}$/);
  });

  it("the company must pick a response deadline between 1 minute and 30 days", async () => {
    const session = await auth.requireSession(company.header);
    const base = { title: "t", description: "d", rewardWei: "1" };
    await rejects(bounties.createDraft(session, base), 400);
    await rejects(bounties.createDraft(session, { ...base, responseWindowSeconds: 59 }), 400);
    await rejects(bounties.createDraft(session, { ...base, responseWindowSeconds: 30 * 24 * 3600 + 1 }), 400);
  });

  after(async () => {
    await db.onModuleDestroy();
  });

  it("links bounty metadata from the company that created it", async () => {
    const listed = await bounties.listOpen();
    assert.equal(listed[0].title, "Payments API");
    assert.equal(listed[0].accepting_reports, true);
  });

  it("the company cannot see a report before it is on-chain", async () => {
    await rejects(reports.getForViewer(await auth.requireSession(company.header), commitment), 403);
    await reports.getForViewer(await auth.requireSession(hunter.header), commitment);
  });

  it("the company cannot report on its own bounty", async () => {
    await rejects(
      reports.createDraft(await auth.requireSession(company.header), { bountyId: "1", title: "t", description: "d", poc: "p" }),
      403,
    );
  });

  it("only the bounty's company can accept or reject, and a rejection needs a reason", async () => {
    await chain(db, [
      event("registry", "ReportSubmitted", { reportId: 1n, bountyId: 1n, hunter: hunter.address, commitment, stake: 1n, responseDeadline: 4102444800n }),
    ]);
    await reports.getForViewer(await auth.requireSession(company.header), commitment);
    await rejects(reports.rejectIntent(await auth.requireSession(otherCompany.header), commitment, "no"), 403);
    await rejects(reports.rejectIntent(await auth.requireSession(company.header), commitment, " "), 400);
    const { intent } = await reports.rejectIntent(await auth.requireSession(company.header), commitment, "Out of scope");
    assert.equal(intent.functionName, "rejectReport");
    assert.equal(intent.address, REGISTRY);
  });

  it("only the author can dispute, only after a rejection, paying the bounty's fee", async () => {
    await rejects(reports.disputeIntent(await auth.requireSession(hunter.header), commitment, "why"), 400);
    await chain(db, [event("registry", "ReportRejected", { reportId: 1n, bountyId: 1n, reasonHash: `0x${"11".repeat(32)}`, disputeDeadline: hoursFromNow(72) })]);
    await rejects(reports.disputeIntent(await auth.requireSession(otherCompany.header), commitment, "why"), 403);
    const { intent } = await reports.disputeIntent(await auth.requireSession(hunter.header), commitment, "It is in scope");
    assert.equal(intent.functionName, "openDispute");
    assert.equal(intent.value, FEE.toString());
  });

  it("eligible arbitrators can read the report and vote; late arbitrators cannot", async () => {
    await chain(db, [
      event("manager", "DisputeCreated", {
        disputeId: 1n, arbitrable: REGISTRY, reportId: 1n, hunter: hunter.address, company: company.address,
        evidenceHash: `0x${"22".repeat(32)}`, openedSeq: 4n, eligible: 4, quorum: 3, deadline: hoursFromNow(72), pot: FEE,
      }),
      event("registry", "ReportDisputed", { reportId: 1n, disputeId: 1n, round: 1 }),
      event("manager", "ArbitratorAdded", { arbitrator: lateArbitrator.address, seq: 5n }),
    ]);
    const voter = await auth.requireSession(panel[0].header);
    await reports.getForViewer(voter, commitment);
    const { intent } = await disputes.voteIntent(voter, "1", true);
    assert.equal(intent.address, MANAGER);

    const late = await auth.requireSession(lateArbitrator.header);
    await rejects(reports.getForViewer(late, commitment), 403);
    await rejects(disputes.voteIntent(late, "1", true), 403);
    await rejects(disputes.getForViewer(late, "1"), 403);
    assert.equal((await disputes.listFor(late)).length, 0);
    assert.equal((await disputes.listFor(voter)).length, 1);
  });

  it("the platform owner cannot read report contents", async () => {
    const owner = await login(auth, newAccount());
    await chain(db, [event("registry", "OwnershipTransferred", { previousOwner: "0x00000000000000000000000000000000000000cc", newOwner: owner.address })]);
    const session = await auth.requireSession(owner.header);
    assert.equal(session.isAdmin, true);
    await rejects(reports.getForViewer(session, commitment), 403);
    await rejects(disputes.getForViewer(session, "1"), 403);
  });

  it("shows a dispute to its participants and nobody else", async () => {
    await disputes.getForViewer(await auth.requireSession(hunter.header), "1");
    await disputes.getForViewer(await auth.requireSession(company.header), "1");
    await rejects(disputes.getForViewer(await auth.requireSession(otherCompany.header), "1"), 403);
    await rejects(reports.getForViewer(await auth.requireSession(otherCompany.header), commitment), 403);
  });

  it("a revoked company keeps managing its bounties and a removed arbitrator keeps its earlier disputes", async () => {
    await chain(db, [
      event("registry", "CompanyRevoked", { company: company.address }),
      event("manager", "ArbitratorRemoved", { arbitrator: panel[1].address, seq: 6n }),
    ]);
    const revoked = await auth.requireSession(company.header);
    assert.equal(revoked.role, "hunter");
    const own = await bounties.listForCompany(revoked.address);
    assert.equal(own.length, 1);
    await rejects(bounties.createDraft(revoked, { title: "t", description: "d", rewardWei: "1" }), 403);
    await reports.getForViewer(revoked, commitment);

    const removed = await auth.requireSession(panel[1].header);
    assert.equal(removed.role, "hunter");
    await disputes.voteIntent(removed, "1", false);
    assert.equal((await disputes.listFor(removed)).length, 1);
    await chain(db, [event("registry", "CompanyApproved", { company: company.address })]);
  });

  it("an arbitrator cannot vote twice and only voters can claim the fee", async () => {
    const voter = await auth.requireSession(panel[0].header);
    await chain(db, [event("manager", "VoteCast", { disputeId: 1n, arbitrator: panel[0].address, upheld: true })]);
    await rejects(disputes.voteIntent(voter, "1", false), 400);
    await chain(db, [event("manager", "DisputeResolved", { disputeId: 1n, ruling: 1, upheld: 1, dismissed: 0 })]);
    await disputes.claimIntent(voter, "1");
    await rejects(disputes.claimIntent(await auth.requireSession(panel[1].header), "1"), 403);
  });

  it("a pending report can be disputed once the company's response deadline has passed", async () => {
    const session = await auth.requireSession(hunter.header);
    const second = await reports.createDraft(session, {
      bountyId: "1", title: "Unanswered finding", description: "Impact", poc: "Steps", attachments: [],
    });
    await chain(db, [
      event("registry", "ReportSubmitted", {
        reportId: 2n, bountyId: 1n, hunter: hunter.address, commitment: second.commitment, stake: 1n, responseDeadline: hoursFromNow(-1),
      }),
    ]);
    await rejects(reports.disputeIntent(await auth.requireSession(otherCompany.header), second.commitment, "why"), 403);
    const { intent } = await reports.disputeIntent(session, second.commitment, "The company never answered");
    assert.equal(intent.functionName, "openDispute");
  });
});
