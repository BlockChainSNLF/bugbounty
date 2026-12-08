import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { network } from "hardhat";
import { getAddress, isAddress, parseEther } from "viem";

const { viem, networkName } = await network.create();
const publicClient = await viem.getPublicClient();
const [owner] = await viem.getWalletClients();

function addressList(name: string) {
  const values = (process.env[name] ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  for (const value of values) {
    if (!isAddress(value)) throw new Error(`${name} contains an invalid address: ${value}`);
  }
  return values.map((value) => getAddress(value));
}

const disputeFee = parseEther(process.env.DISPUTE_FEE_ETH ?? "0.01");
const votingPeriod = Number(process.env.VOTING_PERIOD_SECONDS ?? 3 * 24 * 60 * 60);
const minPanel = Number(process.env.MIN_PANEL ?? 3);
const stakeBps = Number(process.env.STAKE_BPS ?? 200);
const disputeWindow = Number(process.env.DISPUTE_WINDOW_SECONDS ?? 3 * 24 * 60 * 60);
const arbitrators = addressList("ARBITRATOR_ADDRESSES");
const companies = addressList("COMPANY_ADDRESSES");

if (arbitrators.length < minPanel + 1) {
  throw new Error(`ARBITRATOR_ADDRESSES needs at least ${minPanel + 1} addresses so a full panel remains when one of them is involved`);
}

const chainId = await publicClient.getChainId();
const startBlock = await publicClient.getBlockNumber();

const disputeManager = await viem.deployContract("DisputeManager", [disputeFee, votingPeriod, minPanel]);
const registry = await viem.deployContract("BountyRegistry", [disputeManager.address, stakeBps, disputeWindow]);

async function send(hash: `0x${string}`) {
  await publicClient.waitForTransactionReceipt({ hash });
}

await send(await disputeManager.write.setArbitrable([registry.address, true]));
for (const arbitrator of arbitrators) {
  await send(await disputeManager.write.addArbitrator([arbitrator]));
}
for (const company of companies) {
  await send(await registry.write.approveCompany([company]));
}

const deployment = {
  chainId,
  network: networkName,
  registry: registry.address,
  disputeManager: disputeManager.address,
  owner: owner.account.address,
  startBlock: Number(startBlock),
  params: { disputeFee: disputeFee.toString(), votingPeriod, minPanel, stakeBps, disputeWindow },
};

const out = process.env.DEPLOYMENT_OUT
  ?? fileURLToPath(new URL(`../../packages/shared/src/deployments/${chainId}.json`, import.meta.url));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(JSON.stringify(deployment, null, 2));
console.log(`Saved to ${out}`);
