import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { encodeAbiParameters, keccak256, parseEther, toHex, zeroHash } from "viem";

const FEE = parseEther("0.01");
const REWARD = parseEther("1");
const CLAIM = REWARD + FEE;
const STAKE_BPS = 200;
const STAKE = (CLAIM * BigInt(STAKE_BPS)) / 10_000n;
const WINDOW = 3 * 24 * 60 * 60;
const RESPONSE = 7 * 24 * 60 * 60;

const Status = { NONE: 0, PENDING: 1, ACCEPTED: 2, REJECTED: 3, DISPUTED: 4, REJECTION_FINAL: 5, NO_DECISION: 6 };
const Ruling = { NONE: 0, UPHELD: 1, DISMISSED: 2, NO_QUORUM: 3 };

let nextCommitment = 0;
function commitment() {
  nextCommitment += 1;
  return keccak256(toHex(`report-${nextCommitment}`));
}

describe("BountyRegistry", async function () {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const [owner, company, hunter, hunter2, outsider] = await viem.getWalletClients();

  async function deploy() {
    const arbitrator = await viem.deployContract("MockArbitrator", [FEE]);
    const registry = await viem.deployContract("BountyRegistry", [arbitrator.address, STAKE_BPS, WINDOW]);
    await registry.write.approveCompany([company.account.address]);
    return { arbitrator, registry };
  }

  async function withBounty(escrow = CLAIM * 3n) {
    const system = await deploy();
    await system.registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: escrow });
    return { ...system, bountyId: 1n };
  }

  async function submit(registry: any, bountyId: bigint, from = hunter, contentHash = commitment()) {
    await registry.write.submitReport([bountyId, contentHash], { account: from.account, value: STAKE });
    return await registry.read.reportCount();
  }

  async function reportStatus(registry: any, reportId: bigint) {
    const report = await registry.read.reports([reportId]);
    return Number(report[2]);
  }

  async function assertSolvent(registry: any, accounts: `0x${string}`[] = [company.account.address, hunter.account.address, hunter2.account.address]) {
    const balance = await publicClient.getBalance({ address: registry.address });
    let expected = await registry.read.treasury();
    const bountyCount = await registry.read.bountyCount();
    for (let id = 1n; id <= bountyCount; id += 1n) {
      const bounty = await registry.read.bounties([id]);
      expected += bounty[6];
    }
    const reportCount = await registry.read.reportCount();
    for (let id = 1n; id <= reportCount; id += 1n) {
      const report = await registry.read.reports([id]);
      const status = Number(report[2]);
      if (status === Status.PENDING || status === Status.REJECTED || status === Status.DISPUTED) {
        expected += report[5];
      }
    }
    for (const account of accounts) {
      expected += await registry.read.credits([account]);
    }
    assert.equal(balance, expected, "registry balance must equal escrow + live stakes + credits + treasury");
    for (let id = 1n; id <= bountyCount; id += 1n) {
      const bounty = await registry.read.bounties([id]);
      assert.ok(bounty[7] <= bounty[6], "reserved must never exceed escrow");
    }
  }

  it("R1: runs the happy path and pays the hunter on withdraw", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await assertSolvent(registry);
    await registry.write.acceptReport([reportId], { account: company.account });
    assert.equal(await reportStatus(registry, reportId), Status.ACCEPTED);
    assert.equal(await registry.read.credits([hunter.account.address]), REWARD + STAKE);
    await assertSolvent(registry);

    const before = await publicClient.getBalance({ address: hunter.account.address });
    const hash = await registry.write.withdraw({ account: hunter.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const after = await publicClient.getBalance({ address: hunter.account.address });
    assert.equal(after - before + receipt.gasUsed * receipt.effectiveGasPrice, REWARD + STAKE);
    await assertSolvent(registry);
  });

  it("R2: accepts from PENDING and from REJECTED", async function () {
    const { registry, bountyId } = await withBounty();
    const first = await submit(registry, bountyId);
    const second = await submit(registry, bountyId, hunter2);
    await registry.write.acceptReport([first], { account: company.account });
    await registry.write.rejectReport([second, zeroHash], { account: company.account });
    await registry.write.acceptReport([second], { account: company.account });
    assert.equal(await reportStatus(registry, first), Status.ACCEPTED);
    assert.equal(await reportStatus(registry, second), Status.ACCEPTED);
    await assertSolvent(registry);
  });

  it("R3: cannot accept or reject while the report is disputed", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await registry.write.openDispute([reportId, zeroHash], { account: hunter.account, value: FEE });
    await viem.assertions.revertWithCustomError(registry.write.acceptReport([reportId], { account: company.account }), registry, "WrongStatus");
    await viem.assertions.revertWithCustomError(registry.write.rejectReport([reportId, zeroHash], { account: company.account }), registry, "WrongStatus");
  });

  it("R4: rejects a report when free escrow cannot cover another claim", async function () {
    const { registry, bountyId } = await withBounty(CLAIM);
    await submit(registry, bountyId);
    await viem.assertions.revertWithCustomError(
      registry.write.submitReport([bountyId, commitment()], { account: hunter2.account, value: STAKE }),
      registry,
      "InsufficientFreeEscrow",
    );
  });

  it("R5: a commitment can only be used once", async function () {
    const { registry, bountyId } = await withBounty();
    const contentHash = commitment();
    await registry.write.submitReport([bountyId, contentHash], { account: hunter.account, value: STAKE });
    await viem.assertions.revertWithCustomError(
      registry.write.submitReport([bountyId, contentHash], { account: hunter.account, value: STAKE }),
      registry,
      "CommitmentUsed",
    );
    await viem.assertions.revertWithCustomError(
      registry.write.submitReport([bountyId, zeroHash], { account: hunter.account, value: STAKE }),
      registry,
      "InvalidParams",
    );
  });

  it("R5b: copying a pending submitReport (front-running) does not steal the report", async function () {
    const { registry, bountyId } = await withBounty();
    const contentHash = commitment();
    const chainId = BigInt(await publicClient.getChainId());
    const expected = (author: `0x${string}`) => keccak256(encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }],
      [chainId, registry.address, bountyId, author, contentHash],
    ));

    // The attacker sends the victim's exact calldata first.
    const stolen = await submit(registry, bountyId, hunter2, contentHash);
    // The victim's transaction still lands, under the victim's own commitment.
    const real = await submit(registry, bountyId, hunter, contentHash);

    const stolenReport = await registry.read.reports([stolen]);
    const realReport = await registry.read.reports([real]);
    assert.equal(stolenReport[7], expected(hunter2.account.address));
    assert.equal(realReport[7], expected(hunter.account.address));
    assert.notEqual(stolenReport[7], realReport[7], "the attacker's commitment must not match the victim's report content");
    assert.equal(await registry.read.commitmentOf([bountyId, hunter.account.address, contentHash]), realReport[7]);
  });

  it("R6: the company cannot report on its own bounty", async function () {
    const { registry, bountyId } = await withBounty();
    await viem.assertions.revertWithCustomError(
      registry.write.submitReport([bountyId, commitment()], { account: company.account, value: STAKE }),
      registry,
      "NotHunter",
    );
  });

  it("R6b: the submit requires the exact stake", async function () {
    const { registry, bountyId } = await withBounty();
    await viem.assertions.revertWithCustomError(
      registry.write.submitReport([bountyId, commitment()], { account: hunter.account, value: STAKE - 1n }),
      registry,
      "InvalidAmount",
    );
  });

  it("R7: finalizing is blocked before the window ends and while no panel is available", async function () {
    const { registry, arbitrator, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await viem.assertions.revertWithCustomError(registry.write.finalizeRejection([reportId]), registry, "WindowOpen");

    await testClient.increaseTime({ seconds: WINDOW + 1 });
    await testClient.mine({ blocks: 1 });
    await arbitrator.write.setAvailable([false]);
    await viem.assertions.revertWithCustomError(registry.write.finalizeRejection([reportId]), registry, "PanelUnavailable");

    await arbitrator.write.setAvailable([true]);
    await registry.write.finalizeRejection([reportId], { account: outsider.account });
    assert.equal(await reportStatus(registry, reportId), Status.REJECTION_FINAL);
    assert.equal(await registry.read.treasury(), STAKE);
    await assertSolvent(registry);
  });

  it("R8: applies every ruling, including NO_QUORUM in round one and round two", async function () {
    const { registry, arbitrator, bountyId } = await withBounty(CLAIM * 4n);

    const upheld = await submit(registry, bountyId);
    await registry.write.rejectReport([upheld, zeroHash], { account: company.account });
    await registry.write.openDispute([upheld, zeroHash], { account: hunter.account, value: FEE });
    await arbitrator.write.giveRuling([registry.address, 1n, upheld, Ruling.UPHELD]);
    assert.equal(await reportStatus(registry, upheld), Status.ACCEPTED);
    assert.equal(await registry.read.credits([hunter.account.address]), CLAIM + STAKE);
    await assertSolvent(registry);

    const dismissed = await submit(registry, bountyId, hunter2);
    await registry.write.rejectReport([dismissed, zeroHash], { account: company.account });
    await registry.write.openDispute([dismissed, zeroHash], { account: hunter2.account, value: FEE });
    await arbitrator.write.giveRuling([registry.address, 2n, dismissed, Ruling.DISMISSED]);
    assert.equal(await reportStatus(registry, dismissed), Status.REJECTION_FINAL);
    assert.equal(await registry.read.treasury(), STAKE);
    await assertSolvent(registry);

    const noQuorum = await submit(registry, bountyId, hunter2);
    await registry.write.rejectReport([noQuorum, zeroHash], { account: company.account });
    await registry.write.openDispute([noQuorum, zeroHash], { account: hunter2.account, value: FEE });
    await arbitrator.write.giveRuling([registry.address, 3n, noQuorum, Ruling.NO_QUORUM]);
    assert.equal(await reportStatus(registry, noQuorum), Status.REJECTED);
    await assertSolvent(registry);

    await registry.write.openDispute([noQuorum, zeroHash], { account: hunter2.account, value: FEE });
    await arbitrator.write.giveRuling([registry.address, 4n, noQuorum, Ruling.NO_QUORUM]);
    assert.equal(await reportStatus(registry, noQuorum), Status.NO_DECISION);
    assert.equal(await registry.read.credits([hunter2.account.address]), STAKE);
    await viem.assertions.revertWithCustomError(
      registry.write.openDispute([noQuorum, zeroHash], { account: hunter2.account, value: FEE }),
      registry,
      "WrongStatus",
    );
    await assertSolvent(registry);
  });

  it("R9: rule() from the wrong caller or with the wrong dispute id reverts", async function () {
    const { registry, arbitrator, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await registry.write.openDispute([reportId, zeroHash], { account: hunter.account, value: FEE });
    await viem.assertions.revertWithCustomError(
      registry.write.rule([1n, reportId, Ruling.UPHELD], { account: outsider.account }),
      registry,
      "NotArbitrator",
    );
    await viem.assertions.revertWithCustomError(
      arbitrator.write.giveRuling([registry.address, 99n, reportId, Ruling.UPHELD]),
      registry,
      "WrongStatus",
    );
  });

  it("R10: the company can only withdraw unreserved escrow", async function () {
    const { registry, bountyId } = await withBounty(CLAIM * 2n);
    await submit(registry, bountyId);
    await viem.assertions.revertWithCustomError(
      registry.write.withdrawFromBounty([bountyId, CLAIM + 1n], { account: company.account }),
      registry,
      "InsufficientFreeEscrow",
    );
    await viem.assertions.revertWithCustomError(
      registry.write.withdrawFromBounty([bountyId, 1n], { account: outsider.account }),
      registry,
      "NotCompany",
    );
    await registry.write.withdrawFromBounty([bountyId, CLAIM], { account: company.account });
    assert.equal(await registry.read.credits([company.account.address]), CLAIM);
    await assertSolvent(registry);
  });

  it("R11: parameters are bounded and copied into each bounty", async function () {
    const { registry } = await deploy();
    await viem.assertions.revertWithCustomError(registry.write.setParams([99, WINDOW]), registry, "InvalidParams");
    await viem.assertions.revertWithCustomError(registry.write.setParams([1001, WINDOW]), registry, "InvalidParams");
    await viem.assertions.revertWithCustomError(registry.write.setParams([STAKE_BPS, 59]), registry, "InvalidParams");
    await viem.assertions.revertWithCustomError(registry.write.setParams([STAKE_BPS, 30 * 24 * 3600 + 1]), registry, "InvalidParams");
    await viem.assertions.revertWithCustomError(
      registry.write.setParams([500, 3600], { account: outsider.account }),
      registry,
      "OwnableUnauthorizedAccount",
    );

    await registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: CLAIM });
    await registry.write.setParams([500, 3600]);
    await registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: CLAIM });
    const first = await registry.read.bounties([1n]);
    const second = await registry.read.bounties([2n]);
    assert.equal(first[2], STAKE_BPS);
    assert.equal(first[3], WINDOW);
    assert.equal(second[2], 500);
    assert.equal(second[3], 3600);
  });

  it("R12: setArbitrator only affects new bounties", async function () {
    const { registry, arbitrator, bountyId } = await withBounty();
    const replacement = await viem.deployContract("MockArbitrator", [FEE * 2n]);
    await registry.write.setArbitrator([replacement.address]);
    await registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: REWARD + FEE * 2n });
    const old = await registry.read.bounties([bountyId]);
    const fresh = await registry.read.bounties([2n]);
    assert.equal(old[1].toLowerCase(), arbitrator.address.toLowerCase());
    assert.equal(old[5], FEE);
    assert.equal(fresh[1].toLowerCase(), replacement.address.toLowerCase());
    assert.equal(fresh[5], FEE * 2n);
  });

  it("R13: stays solvent through a mixed scenario", async function () {
    const { registry, arbitrator, bountyId } = await withBounty(CLAIM * 3n);
    const a = await submit(registry, bountyId);
    await assertSolvent(registry);
    const b = await submit(registry, bountyId, hunter2);
    await assertSolvent(registry);
    await registry.write.fundBounty([bountyId], { account: company.account, value: CLAIM });
    await assertSolvent(registry);
    await registry.write.rejectReport([a, zeroHash], { account: company.account });
    await registry.write.openDispute([a, zeroHash], { account: hunter.account, value: FEE });
    await assertSolvent(registry);
    await registry.write.acceptReport([b], { account: company.account });
    await assertSolvent(registry);
    await arbitrator.write.giveRuling([registry.address, 1n, a, Ruling.DISMISSED]);
    await assertSolvent(registry);
    const c = await submit(registry, bountyId);
    await registry.write.rejectReport([c, zeroHash], { account: company.account });
    await testClient.increaseTime({ seconds: WINDOW + 1 });
    await testClient.mine({ blocks: 1 });
    await registry.write.finalizeRejection([c]);
    await assertSolvent(registry);
    await registry.write.withdraw({ account: hunter2.account });
    const free = await registry.read.freeEscrow([bountyId]);
    await registry.write.withdrawFromBounty([bountyId, free], { account: company.account });
    await registry.write.withdraw({ account: company.account });
    await assertSolvent(registry);
  });

  it("only approved companies can create bounties", async function () {
    const { registry } = await deploy();
    await viem.assertions.revertWithCustomError(
      registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: outsider.account, value: CLAIM }),
      registry,
      "NotApprovedCompany",
    );
    await registry.write.revokeCompany([company.account.address]);
    await viem.assertions.revertWithCustomError(
      registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: CLAIM }),
      registry,
      "NotApprovedCompany",
    );
  });

  it("a revoked company keeps managing the bounties it already created", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.revokeCompany([company.account.address]);
    await registry.write.acceptReport([reportId], { account: company.account });
    assert.equal(await reportStatus(registry, reportId), Status.ACCEPTED);
  });

  it("only the hunter can open a dispute, and only with the bounty's fee", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await viem.assertions.revertWithCustomError(
      registry.write.openDispute([reportId, zeroHash], { account: hunter2.account, value: FEE }),
      registry,
      "NotHunter",
    );
    await viem.assertions.revertWithCustomError(
      registry.write.openDispute([reportId, zeroHash], { account: hunter.account, value: FEE - 1n }),
      registry,
      "InvalidAmount",
    );
  });

  it("v1 regression: one rejection does not reset another report's dispute window", async function () {
    const { registry, bountyId } = await withBounty();
    const first = await submit(registry, bountyId);
    const second = await submit(registry, bountyId, hunter2);
    await registry.write.rejectReport([first, zeroHash], { account: company.account });
    await testClient.increaseTime({ seconds: WINDOW - 60 });
    await testClient.mine({ blocks: 1 });
    await registry.write.rejectReport([second, zeroHash], { account: company.account });
    await registry.write.openDispute([first, zeroHash], { account: hunter.account, value: FEE });
    await testClient.increaseTime({ seconds: 120 });
    await testClient.mine({ blocks: 1 });
    await viem.assertions.revertWithCustomError(registry.write.finalizeRejection([second]), registry, "WindowOpen");
  });

  it("v1 regression: reports can be resolved in any order", async function () {
    const { registry, bountyId } = await withBounty();
    const first = await submit(registry, bountyId);
    const second = await submit(registry, bountyId, hunter2);
    await registry.write.acceptReport([second], { account: company.account });
    await registry.write.rejectReport([first, zeroHash], { account: company.account });
    assert.equal(await reportStatus(registry, first), Status.REJECTED);
  });

  it("v1 regression: report ids are not capped at 255", async function () {
    const { registry, bountyId } = await withBounty(CLAIM * 300n);
    for (let index = 0; index < 256; index += 1) {
      await submit(registry, bountyId, index % 2 === 0 ? hunter : hunter2);
    }
    assert.equal(await registry.read.reportCount(), 256n);
  });

  it("R14: the company chooses a bounded response window per bounty", async function () {
    const { registry } = await deploy();
    for (const bad of [59, 30 * 24 * 60 * 60 + 1]) {
      await viem.assertions.revertWithCustomError(
        registry.write.createBounty([REWARD, bad, zeroHash], { account: company.account, value: CLAIM }),
        registry,
        "InvalidParams",
      );
    }
    await registry.write.createBounty([REWARD, 3600, zeroHash], { account: company.account, value: CLAIM });
    const bounty = await registry.read.bounties([1n]);
    assert.equal(bounty[8], 3600);
  });

  it("R15: an unanswered report can be disputed only after the response deadline", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    const report = await registry.read.reports([reportId]);
    const block = await publicClient.getBlock();
    assert.equal(report[8], block.timestamp + BigInt(RESPONSE));

    await viem.assertions.revertWithCustomError(
      registry.write.openDispute([reportId, zeroHash], { account: hunter.account, value: FEE }),
      registry,
      "WrongStatus",
    );

    await testClient.increaseTime({ seconds: RESPONSE + 1 });
    await testClient.mine({ blocks: 1 });
    await viem.assertions.revertWithCustomError(
      registry.write.openDispute([reportId, zeroHash], { account: hunter2.account, value: FEE }),
      registry,
      "NotHunter",
    );
    await registry.write.openDispute([reportId, zeroHash], { account: hunter.account, value: FEE });
    assert.equal(await reportStatus(registry, reportId), Status.DISPUTED);
    await assertSolvent(registry);
  });

  it("R16: the company can still answer after the deadline while the hunter has not disputed", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await testClient.increaseTime({ seconds: RESPONSE + 1 });
    await testClient.mine({ blocks: 1 });
    await registry.write.acceptReport([reportId], { account: company.account });
    assert.equal(await reportStatus(registry, reportId), Status.ACCEPTED);
    await assertSolvent(registry);
  });

  it("R17: only the owner withdraws the treasury, and never more than it holds", async function () {
    const { registry, bountyId } = await withBounty();
    const reportId = await submit(registry, bountyId);
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await testClient.increaseTime({ seconds: WINDOW + 1 });
    await testClient.mine({ blocks: 1 });
    await registry.write.finalizeRejection([reportId]);
    assert.equal(await registry.read.treasury(), STAKE);

    await viem.assertions.revertWithCustomError(
      registry.write.withdrawTreasury([outsider.account.address, STAKE], { account: outsider.account }),
      registry,
      "OwnableUnauthorizedAccount",
    );
    await viem.assertions.revertWithCustomError(registry.write.withdrawTreasury([outsider.account.address, STAKE + 1n]), registry, "InvalidAmount");
    await viem.assertions.revertWithCustomError(registry.write.withdrawTreasury([outsider.account.address, 0n]), registry, "InvalidAmount");

    const before = await publicClient.getBalance({ address: outsider.account.address });
    await registry.write.withdrawTreasury([outsider.account.address, STAKE]);
    assert.equal(await publicClient.getBalance({ address: outsider.account.address }), before + STAKE);
    assert.equal(await registry.read.treasury(), 0n);
    await assertSolvent(registry);
  });
});
