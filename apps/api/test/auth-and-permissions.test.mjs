import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { AuthService } from "../dist/auth/auth.service.js";
import { BountiesService } from "../dist/bounties/bounties.service.js";
import { DatabaseService } from "../dist/db/database.service.js";
import { DisputesService } from "../dist/disputes/disputes.service.js";
import { ReportsService } from "../dist/reports/reports.service.js";
import { StorageService } from "../dist/storage/storage.service.js";

const ORIGIN = "http://localhost:3000";
process.env.APP_URL = ORIGIN;
process.env.CHAIN_ID = "11155111";
delete process.env.RPC_URL;
delete process.env.ADMIN_WALLET;

const databases = [];

async function openDb() {
  const db = new DatabaseService();
  await db.onModuleInit();
  databases.push(db);
  return db;
}

async function login(auth, account) {
  const { message } = await auth.createNonce(account.address, ORIGIN);
  const signature = await account.signMessage({ message });
  const session = await auth.verify(account.address, signature);
  return { session, signature, header: `Bearer ${session.token}` };
}

function newAccount() {
  return privateKeyToAccount(generatePrivateKey());
}

async function rejects(promise, status) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.getStatus?.(), status, error.message);
    return true;
  });
}

describe("wallet login", () => {
  let db;
  let auth;

  before(async () => {
    db = await openDb();
    auth = new AuthService(db);
  });

  it("issues a SIWE message bound to the site, chain and nonce", async () => {
    const account = newAccount();
    const { nonce, message } = await auth.createNonce(account.address, ORIGIN);
    assert.match(message, /^localhost:3000 wants you to sign in with your Ethereum account:/);
    assert.match(message, new RegExp(`Nonce: ${nonce}`));
    assert.match(message, /Chain ID: 11155111/);
    assert.match(message, new RegExp(account.address));
  });

  it("keeps the session valid after the API restarts", async () => {
    const account = newAccount();
    const { header } = await login(auth, account);
    const restarted = new AuthService(await openDb());
    const session = await restarted.requireSession(header);
    assert.equal(session.address, account.address.toLowerCase());
  });

  it("keeps a pending nonce valid after the API restarts", async () => {
    const account = newAccount();
    const { message } = await auth.createNonce(account.address, ORIGIN);
    const signature = await account.signMessage({ message });
    const restarted = new AuthService(await openDb());
    const session = await restarted.verify(account.address, signature);
    assert.equal(session.address, account.address.toLowerCase());
  });

  it("rejects a replayed nonce", async () => {
    const account = newAccount();
    const { signature } = await login(auth, account);
    await rejects(auth.verify(account.address, signature), 401);
  });

  it("rejects a signature from another wallet", async () => {
    const account = newAccount();
    const { message } = await auth.createNonce(account.address, ORIGIN);
    const signature = await newAccount().signMessage({ message });
    await rejects(auth.verify(account.address, signature), 401);
  });

  it("rejects an expired session", async () => {
    const { header, session } = await login(auth, newAccount());
    await db.query("update auth_sessions set expires_at = now() - interval '1 second' where address = $1", [session.address]);
    await rejects(auth.requireSession(header), 401);
  });

  it("rejects a session after logout", async () => {
    const { header } = await login(auth, newAccount());
    await auth.logout(header);
    await rejects(auth.requireSession(header), 401);
  });

  it("never stores the session token in plain text", async () => {
    const { session } = await login(auth, newAccount());
    const stored = await db.query("select token_hash from auth_sessions where address = $1", [session.address]);
    assert.ok(stored.rows.length > 0);
    assert.ok(stored.rows.every((row) => row.token_hash !== session.token));
  });

  it("applies a role change on the next request", async () => {
    const { header, session } = await login(auth, newAccount());
    await rejects(auth.requireRole(header, ["company"]), 403);
    await db.query("update users set role = 'company', company_approved = true where address = $1", [session.address]);
    const updated = await auth.requireRole(header, ["company"]);
    assert.equal(updated.role, "company");
    assert.equal(updated.companyApproved, true);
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
  let arbitrator;
  let reportId;
  let disputeId;
  const bountyAddress = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();

  before(async () => {
    db = await openDb();
    auth = new AuthService(db);
    disputes = new DisputesService(db);
    bounties = new BountiesService(db);
    reports = new ReportsService(db, new StorageService(), disputes);

    company = await login(auth, newAccount());
    otherCompany = await login(auth, newAccount());
    hunter = await login(auth, newAccount());
    arbitrator = await login(auth, newAccount());
    for (const actor of [company, otherCompany]) {
      await db.query("update users set role = 'company', company_approved = true where address = $1", [actor.session.address]);
    }
    await db.query("update users set role = 'arbitrator' where address = $1", [arbitrator.session.address]);

    await db.query(
      `insert into bounties (address, title, description, reward_wei, chain_id, company_address, created_by)
       values ($1, 'Test bounty', 'Scope', '1000', 11155111, $2, $2)`,
      [bountyAddress, company.session.address],
    );
    reportId = crypto.randomUUID();
    await db.query(
      `insert into reports (id, bounty_address, author_address, title, description, poc, report_hash, status, report_id_on_chain)
       values ($1, $2, $3, 'Finding', 'Impact', 'Steps', '0x00', 'DISPUTED', 0)`,
      [reportId, bountyAddress, hunter.session.address],
    );
    disputeId = `${bountyAddress}:0`;
    await db.query(
      `insert into disputes (id, dispute_id_on_chain, bounty_address, report_id_on_chain, hunter_address, status)
       values ($1, 0, $2, 0, $3, 'OPEN')`,
      [disputeId, bountyAddress, hunter.session.address],
    );
  });

  it("lists a bounty's reports only for that bounty's company", async () => {
    const own = await auth.requireRole(company.header, ["company", "admin"]);
    const rows = await bounties.getReports(bountyAddress, own);
    assert.equal(rows.length, 1);
    const other = await auth.requireRole(otherCompany.header, ["company", "admin"]);
    await rejects(bounties.getReports(bountyAddress, other), 403);
  });

  it("lets the author and the company read a report", async () => {
    await reports.assertCanViewReport(await auth.requireSession(hunter.header), reportId);
    await reports.assertCanViewReport(await auth.requireSession(company.header), reportId);
  });

  it("does not let an unassigned arbitrator or another company read a report", async () => {
    await rejects(reports.assertCanViewReport(await auth.requireSession(arbitrator.header), reportId), 403);
    await rejects(reports.assertCanViewReport(await auth.requireSession(otherCompany.header), reportId), 403);
  });

  it("shows a dispute only to its participants", async () => {
    const hunterView = await disputes.getForViewer(disputeId, await auth.requireSession(hunter.header));
    assert.equal(hunterView.id, disputeId);
    await disputes.getForViewer(disputeId, await auth.requireSession(company.header));
    await rejects(disputes.getForViewer(disputeId, await auth.requireSession(otherCompany.header)), 403);
    await rejects(disputes.getForViewer(disputeId, await auth.requireSession(arbitrator.header)), 403);
  });

  it("lists only assigned disputes to an arbitrator", async () => {
    const listed = await disputes.listFor(await auth.requireSession(arbitrator.header));
    assert.equal(listed.some((dispute) => dispute.id === disputeId), false);
  });
});

after(async () => {
  for (const db of databases) {
    await db.onModuleDestroy();
  }
});
