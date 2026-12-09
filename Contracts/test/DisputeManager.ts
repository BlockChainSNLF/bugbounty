import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { getAddress, parseEther, zeroHash } from "viem";

const FEE = parseEther("0.01");
const VOTING = 3 * 24 * 60 * 60;
const MIN_PANEL = 3;

const Ruling = { NONE: 0, UPHELD: 1, DISMISSED: 2, NO_QUORUM: 3 };

describe("DisputeManager", async function () {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const wallets = await viem.getWalletClients();
  const [owner, hunter, company, outsider, ...pool] = wallets;

  async function deploy(arbitratorCount = 5) {
    const manager = await viem.deployContract("DisputeManager", [FEE, VOTING, MIN_PANEL]);
    const arbitrable = await viem.deployContract("MockArbitrable", [manager.address]);
    await manager.write.setArbitrable([arbitrable.address, true]);
    const arbitrators = pool.slice(0, arbitratorCount);
    for (const arbitrator of arbitrators) {
      await manager.write.addArbitrator([arbitrator.account.address]);
    }
    return { manager, arbitrable, arbitrators };
  }

  async function open(arbitrable: any, value = FEE) {
    await arbitrable.write.open([7n, hunter.account.address, company.account.address], { value });
  }

  async function dispute(manager: any, id = 1n) {
    const d = await manager.read.disputes([id]);
    return { eligible: d[6], quorum: d[7], upheld: d[8], dismissed: d[9], pot: d[10], paidOut: d[11], ruling: Number(d[12]) };
  }

  async function assertSolvent(manager: any, accounts: `0x${string}`[]) {
    const balance = await publicClient.getBalance({ address: manager.address });
    let expected = 0n;
    const count = await manager.read.disputeCount();
    for (let id = 1n; id <= count; id += 1n) {
      const d = await dispute(manager, id);
      if (d.ruling === Ruling.NONE) expected += d.pot;
      if (d.ruling === Ruling.UPHELD || d.ruling === Ruling.DISMISSED) expected += d.pot - d.paidOut;
    }
    for (const account of accounts) {
      expected += await manager.read.credits([account]);
    }
    assert.equal(balance, expected, "manager balance must equal open pots + unclaimed fees + credits");
  }

  it("D1: only an allow-listed arbitrable can open a dispute (v1 pool lockup)", async function () {
    const { manager } = await deploy();
    await viem.assertions.revertWithCustomError(
      manager.write.createDispute([1n, hunter.account.address, company.account.address, zeroHash], { account: outsider.account, value: FEE }),
      manager,
      "NotArbitrable",
    );
    const rogue = await viem.deployContract("MockArbitrable", [manager.address]);
    await viem.assertions.revertWithCustomError(open(rogue), manager, "NotArbitrable");
  });

  it("D2: the hunter and the company are not counted as eligible", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(5);
    await manager.write.addArbitrator([hunter.account.address]);
    await manager.write.addArbitrator([company.account.address]);
    await open(arbitrable);
    const d = await dispute(manager);
    assert.equal(d.eligible, arbitrators.length);
    assert.equal(d.quorum, Math.floor(arbitrators.length / 2) + 1);
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, true], { account: hunter.account }), manager, "NotEligible");
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, false], { account: company.account }), manager, "NotEligible");
  });

  it("D2b: a dispute cannot open while the eligible panel is too small", async function () {
    const { manager, arbitrable } = await deploy(2);
    assert.equal(await manager.read.isAvailable([hunter.account.address, company.account.address]), false);
    await viem.assertions.revertWithCustomError(open(arbitrable), manager, "PanelTooSmall");
  });

  it("D3: eligibility is fixed when the dispute opens", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(4);
    await open(arbitrable);
    const late = pool[6];
    await manager.write.addArbitrator([late.account.address]);
    await manager.write.removeArbitrator([arbitrators[0].account.address]);
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, true], { account: late.account }), manager, "NotEligible");
    await manager.write.vote([1n, true], { account: arbitrators[0].account });

    await manager.write.addArbitrator([arbitrators[0].account.address]);
    await open(arbitrable);
    await manager.write.vote([2n, true], { account: arbitrators[0].account });
    await viem.assertions.revertWithCustomError(manager.write.vote([2n, false], { account: arbitrators[0].account }), manager, "AlreadyVoted");

    await manager.write.removeArbitrator([arbitrators[1].account.address]);
    await manager.write.addArbitrator([arbitrators[1].account.address]);
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, true], { account: arbitrators[1].account }), manager, "NotEligible");
  });

  it("D4: resolves early once one side reaches quorum", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(5);
    await open(arbitrable);
    await manager.write.vote([1n, true], { account: arbitrators[0].account });
    await manager.write.vote([1n, true], { account: arbitrators[1].account });
    await viem.assertions.revertWithCustomError(manager.write.resolve([1n]), manager, "TooEarly");
    await manager.write.vote([1n, true], { account: arbitrators[2].account });
    await manager.write.resolve([1n], { account: outsider.account });
    assert.equal((await dispute(manager)).ruling, Ruling.UPHELD);
    assert.equal(await arbitrable.read.lastRuling(), Ruling.UPHELD);
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, false], { account: arbitrators[3].account }), manager, "AlreadyResolved");
  });

  it("D5: without quorum the fee goes back to the hunter", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(5);
    await open(arbitrable);
    await manager.write.vote([1n, true], { account: arbitrators[0].account });
    await manager.write.vote([1n, false], { account: arbitrators[1].account });
    await testClient.increaseTime({ seconds: VOTING + 1 });
    await testClient.mine({ blocks: 1 });
    await viem.assertions.revertWithCustomError(manager.write.vote([1n, true], { account: arbitrators[2].account }), manager, "VotingClosed");
    await manager.write.resolve([1n]);
    assert.equal((await dispute(manager)).ruling, Ruling.NO_QUORUM);
    assert.equal(await manager.read.credits([hunter.account.address]), FEE);
    await viem.assertions.revertWithCustomError(manager.write.claimFee([1n], { account: arbitrators[0].account }), manager, "NothingToClaim");
    await assertSolvent(manager, [hunter.account.address, ...arbitrators.map((a) => a.account.address)]);
  });

  it("D6: a tie is DISMISSED", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(6);
    await open(arbitrable);
    assert.equal((await dispute(manager)).quorum, 4);
    await manager.write.vote([1n, true], { account: arbitrators[0].account });
    await manager.write.vote([1n, true], { account: arbitrators[1].account });
    await manager.write.vote([1n, false], { account: arbitrators[2].account });
    await manager.write.vote([1n, false], { account: arbitrators[3].account });
    await testClient.increaseTime({ seconds: VOTING + 1 });
    await testClient.mine({ blocks: 1 });
    await manager.write.resolve([1n]);
    assert.equal((await dispute(manager)).ruling, Ruling.DISMISSED);
  });

  it("D7: every voter gets an equal share and the remainder stays in the contract", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(5);
    const pot = 100n;
    await arbitrable.write.open([7n, hunter.account.address, company.account.address], { value: pot });
    for (const voter of arbitrators.slice(0, 3)) {
      await manager.write.vote([1n, voter !== arbitrators[2]], { account: voter.account });
    }
    await testClient.increaseTime({ seconds: VOTING + 1 });
    await testClient.mine({ blocks: 1 });
    await manager.write.resolve([1n]);
    for (const voter of arbitrators.slice(0, 3)) {
      await viem.assertions.emitWithArgs(
        manager.write.claimFee([1n], { account: voter.account }),
        manager,
        "FeeClaimed",
        [1n, getAddress(voter.account.address), 33n],
      );
      assert.equal(await manager.read.credits([voter.account.address]), 33n);
    }
    await viem.assertions.revertWithCustomError(manager.write.claimFee([1n], { account: arbitrators[0].account }), manager, "NothingToClaim");
    await viem.assertions.revertWithCustomError(manager.write.claimFee([1n], { account: arbitrators[4].account }), manager, "NothingToClaim");
    assert.equal((await dispute(manager)).paidOut, 99n);
    await assertSolvent(manager, arbitrators.map((a) => a.account.address));
  });

  it("D8: stays solvent across disputes, claims and withdrawals", async function () {
    const { manager, arbitrable, arbitrators } = await deploy(5);
    const accounts = [hunter.account.address, ...arbitrators.map((a) => a.account.address)];
    await open(arbitrable);
    await open(arbitrable);
    await assertSolvent(manager, accounts);
    for (const voter of arbitrators.slice(0, 3)) {
      await manager.write.vote([1n, false], { account: voter.account });
    }
    await manager.write.resolve([1n]);
    await assertSolvent(manager, accounts);
    await manager.write.claimFee([1n], { account: arbitrators[0].account });
    await manager.write.withdraw({ account: arbitrators[0].account });
    await assertSolvent(manager, accounts);
    await testClient.increaseTime({ seconds: VOTING + 1 });
    await testClient.mine({ blocks: 1 });
    await manager.write.resolve([2n]);
    await manager.write.withdraw({ account: hunter.account });
    await assertSolvent(manager, accounts);
  });

  it("parameters are bounded and owner-only", async function () {
    const { manager } = await deploy(3);
    await viem.assertions.revertWithCustomError(manager.write.setParams([0n, VOTING, MIN_PANEL]), manager, "InvalidParams");
    await viem.assertions.revertWithCustomError(manager.write.setParams([parseEther("0.11"), VOTING, MIN_PANEL]), manager, "InvalidParams");
    await viem.assertions.revertWithCustomError(manager.write.setParams([FEE, 59, MIN_PANEL]), manager, "InvalidParams");
    await viem.assertions.revertWithCustomError(manager.write.setParams([FEE, VOTING, 2]), manager, "InvalidParams");
    await viem.assertions.revertWithCustomError(manager.write.setParams([FEE, VOTING, 16]), manager, "InvalidParams");
    await viem.assertions.revertWithCustomError(
      manager.write.addArbitrator([outsider.account.address], { account: outsider.account }),
      manager,
      "OwnableUnauthorizedAccount",
    );
  });
});
