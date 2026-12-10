import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { keccak256, parseEther, toHex, zeroHash } from "viem";

const FEE = parseEther("0.01");
const REWARD = parseEther("1");
const CLAIM = REWARD + FEE;
const STAKE_BPS = 200;
const STAKE = (CLAIM * BigInt(STAKE_BPS)) / 10_000n;
const WINDOW = 3 * 24 * 60 * 60;
const RESPONSE = 7 * 24 * 60 * 60;
const VOTING = 3 * 24 * 60 * 60;

const Status = { PENDING: 1, ACCEPTED: 2, REJECTED: 3, DISPUTED: 4, REJECTION_FINAL: 5, NO_DECISION: 6 };
const Ruling = { UPHELD: 1, DISMISSED: 2, NO_QUORUM: 3 };

let counter = 0;
const commitment = () => keccak256(toHex(`integration-${++counter}`));

describe("BountyRegistry + DisputeManager", async function () {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const [owner, company, hunter, outsider, a1, a2, a3, a4] = await viem.getWalletClients();
  const panel = [a1, a2, a3, a4];

  async function deploy() {
    const manager = await viem.deployContract("DisputeManager", [FEE, VOTING, 3]);
    const registry = await viem.deployContract("BountyRegistry", [manager.address, STAKE_BPS, WINDOW]);
    await manager.write.setArbitrable([registry.address, true]);
    for (const arbitrator of panel) {
      await manager.write.addArbitrator([arbitrator.account.address]);
    }
    await registry.write.approveCompany([company.account.address]);
    await registry.write.createBounty([REWARD, RESPONSE, zeroHash], { account: company.account, value: CLAIM * 2n });
    return { manager, registry };
  }

  async function disputedReport(registry: any, from = hunter) {
    await registry.write.submitReport([1n, commitment()], { account: from.account, value: STAKE });
    const reportId = await registry.read.reportCount();
    await registry.write.rejectReport([reportId, zeroHash], { account: company.account });
    await registry.write.openDispute([reportId, zeroHash], { account: from.account, value: FEE });
    const report = await registry.read.reports([reportId]);
    return { reportId, disputeId: report[6] };
  }

  async function status(registry: any, reportId: bigint) {
    return Number((await registry.read.reports([reportId]))[2]);
  }

  async function pastDeadline() {
    await testClient.increaseTime({ seconds: VOTING + 1 });
    await testClient.mine({ blocks: 1 });
  }

  it("I1: an upheld dispute pays the hunter reward, stake and fee back", async function () {
    const { manager, registry } = await deploy();
    const { reportId, disputeId } = await disputedReport(registry);
    for (const voter of [a1, a2, a3]) {
      await manager.write.vote([disputeId, true], { account: voter.account });
    }
    await manager.write.resolve([disputeId], { account: outsider.account });
    assert.equal(await status(registry, reportId), Status.ACCEPTED);
    assert.equal(await registry.read.credits([hunter.account.address]), CLAIM + STAKE);

    const before = await publicClient.getBalance({ address: hunter.account.address });
    const hash = await registry.write.withdraw({ account: hunter.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const after = await publicClient.getBalance({ address: hunter.account.address });
    assert.equal(after - before + receipt.gasUsed * receipt.effectiveGasPrice, CLAIM + STAKE);

    for (const voter of [a1, a2, a3]) {
      await manager.write.claimFee([disputeId], { account: voter.account });
    }
    assert.equal(await manager.read.credits([a1.account.address]), FEE / 3n);
  });

  it("I2: a dismissed dispute makes the rejection final and burns the stake", async function () {
    const { manager, registry } = await deploy();
    const { reportId, disputeId } = await disputedReport(registry);
    for (const voter of [a1, a2, a3]) {
      await manager.write.vote([disputeId, false], { account: voter.account });
    }
    await manager.write.resolve([disputeId]);
    assert.equal(await status(registry, reportId), Status.REJECTION_FINAL);
    assert.equal(await registry.read.treasury(), STAKE);
    assert.equal(await registry.read.freeEscrow([1n]), CLAIM * 2n);
  });

  it("I3: no quorum twice ends in NO_DECISION and refunds the hunter", async function () {
    const { manager, registry } = await deploy();
    const first = await disputedReport(registry);
    await pastDeadline();
    await manager.write.resolve([first.disputeId]);
    assert.equal(await status(registry, first.reportId), Status.REJECTED);

    await registry.write.openDispute([first.reportId, zeroHash], { account: hunter.account, value: FEE });
    const second = (await registry.read.reports([first.reportId]))[6];
    await pastDeadline();
    await manager.write.resolve([second]);
    assert.equal(await status(registry, first.reportId), Status.NO_DECISION);
    assert.equal(await registry.read.credits([hunter.account.address]), STAKE);
    assert.equal(await manager.read.credits([hunter.account.address]), FEE * 2n);
    assert.equal(await registry.read.freeEscrow([1n]), CLAIM * 2n);
  });

  it("I4: a reentrant withdraw cannot drain the registry", async function () {
    const { registry } = await deploy();
    const attacker = await viem.deployContract("ReentrantHunter", [registry.address]);
    await attacker.write.submit([1n, commitment()], { value: STAKE });
    await registry.write.acceptReport([1n], { account: company.account });
    const balanceBefore = await publicClient.getBalance({ address: registry.address });
    await attacker.write.attack();
    assert.equal(await attacker.read.reentryFailed(), true);
    const balanceAfter = await publicClient.getBalance({ address: registry.address });
    assert.equal(balanceBefore - balanceAfter, REWARD + STAKE);
  });

  it("D9: rule() lands for every ruling the manager can produce", async function () {
    const { manager, registry } = await deploy();
    await registry.write.fundBounty([1n], { account: company.account, value: CLAIM * 2n });

    const upheld = await disputedReport(registry);
    for (const voter of [a1, a2, a3]) await manager.write.vote([upheld.disputeId, true], { account: voter.account });
    await manager.write.resolve([upheld.disputeId]);

    const dismissed = await disputedReport(registry, outsider);
    for (const voter of [a1, a2, a3]) await manager.write.vote([dismissed.disputeId, false], { account: voter.account });
    await manager.write.resolve([dismissed.disputeId]);

    const noQuorum = await disputedReport(registry);
    await pastDeadline();
    await manager.write.resolve([noQuorum.disputeId]);

    for (const id of [upheld.disputeId, dismissed.disputeId, noQuorum.disputeId]) {
      assert.notEqual(Number((await manager.read.disputes([id]))[12]), 0);
    }
    assert.equal(await status(registry, upheld.reportId), Status.ACCEPTED);
    assert.equal(await status(registry, dismissed.reportId), Status.REJECTION_FINAL);
    assert.equal(await status(registry, noQuorum.reportId), Status.REJECTED);
  });

  it("v1 regression: a recipient that rejects ETH does not block anyone else", async function () {
    const { registry } = await deploy();
    const rejecting = await viem.deployContract("RejectingHunter", [registry.address]);
    await rejecting.write.submit([1n, commitment()], { value: STAKE });
    await registry.write.submitReport([1n, commitment()], { account: hunter.account, value: STAKE });
    await registry.write.acceptReport([1n], { account: company.account });
    await registry.write.acceptReport([2n], { account: company.account });
    await viem.assertions.revertWithCustomError(rejecting.write.withdraw(), registry, "TransferFailed");
    await registry.write.withdraw({ account: hunter.account });
    assert.equal(await registry.read.credits([hunter.account.address]), 0n);
    assert.equal(await registry.read.credits([rejecting.address]), REWARD + STAKE);
  });

  it("v1 regression: a report that wins a dispute after another was accepted still gets paid", async function () {
    const { manager, registry } = await deploy();
    await registry.write.submitReport([1n, commitment()], { account: outsider.account, value: STAKE });
    await registry.write.acceptReport([1n], { account: company.account });
    const { reportId, disputeId } = await disputedReport(registry);
    for (const voter of [a1, a2, a3]) {
      await manager.write.vote([disputeId, true], { account: voter.account });
    }
    await manager.write.resolve([disputeId]);
    assert.equal(await status(registry, reportId), Status.ACCEPTED);
    assert.equal(await registry.read.credits([hunter.account.address]), CLAIM + STAKE);
  });

  it("the company cannot vote on a dispute about its own bounty even if it is an arbitrator", async function () {
    const { manager, registry } = await deploy();
    await manager.write.addArbitrator([company.account.address]);
    const { disputeId } = await disputedReport(registry);
    await viem.assertions.revertWithCustomError(manager.write.vote([disputeId, false], { account: company.account }), manager, "NotEligible");
  });

  it("a rejection cannot be finalized while no panel is available", async function () {
    const { manager, registry } = await deploy();
    await registry.write.submitReport([1n, commitment()], { account: hunter.account, value: STAKE });
    await registry.write.rejectReport([1n, zeroHash], { account: company.account });
    await manager.write.removeArbitrator([a1.account.address]);
    await manager.write.removeArbitrator([a2.account.address]);
    await testClient.increaseTime({ seconds: WINDOW + 1 });
    await testClient.mine({ blocks: 1 });
    await viem.assertions.revertWithCustomError(registry.write.finalizeRejection([1n]), registry, "PanelUnavailable");
    await manager.write.addArbitrator([a1.account.address]);
    await registry.write.finalizeRejection([1n]);
    assert.equal(await status(registry, 1n), Status.REJECTION_FINAL);
  });
});
