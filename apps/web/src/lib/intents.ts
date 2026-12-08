import { getAccount, waitForTransactionReceipt, writeContract } from "@wagmi/core";
import type { Abi, AbiFunction } from "viem";

import { bountyRegistryAbi, disputeManagerAbi } from "@bugbounty/shared/contracts-v2";

import { api } from "./api";
import { sepolia } from "wagmi/chains";

import { wagmiConfig } from "./wagmi";

export type Intent = {
  contract: "registry" | "manager";
  address: string;
  functionName: string;
  args: Array<string | boolean>;
  value: string;
};

function coerceArgs(abi: Abi, functionName: string, args: Array<string | boolean>) {
  const fn = abi.find(
    (item): item is AbiFunction => item.type === "function" && item.name === functionName && item.inputs.length === args.length,
  );
  if (!fn) {
    throw new Error(`Unknown contract function ${functionName}`);
  }
  return args.map((arg, index) => (/^u?int/.test(fn.inputs[index].type) ? BigInt(arg as string) : arg));
}

export async function waitForIndexer(blockNumber: bigint) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const status = await api<{ lastBlock: number | null }>("/indexer/sync", { method: "POST" }).catch(() => null);
    if (status?.lastBlock !== null && status?.lastBlock !== undefined && BigInt(status.lastBlock) >= blockNumber) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error("The transaction was confirmed, but the app is still catching up. Refresh in a minute.");
}

export async function sendIntent(intent: Intent, onSubmitted?: (hash: `0x${string}`) => void) {
  const account = getAccount(wagmiConfig);
  if (!account.address) {
    throw new Error("Connect your wallet to continue.");
  }
  const abi = (intent.contract === "registry" ? bountyRegistryAbi : disputeManagerAbi) as Abi;
  const hash = await writeContract(wagmiConfig, {
    address: intent.address as `0x${string}`,
    abi,
    functionName: intent.functionName,
    args: coerceArgs(abi, intent.functionName, intent.args),
    value: BigInt(intent.value || "0"),
    account: account.address,
    chainId: sepolia.id,
  } as never);
  onSubmitted?.(hash);
  const receipt = await waitForTransactionReceipt(wagmiConfig, { hash, chainId: sepolia.id });
  if (receipt.status !== "success") {
    throw new Error("The transaction reverted.");
  }
  await waitForIndexer(receipt.blockNumber);
  return hash;
}
