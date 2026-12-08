import type { Abi, AbiFunction } from "viem";

import { bountyRegistryAbi, disputeManagerAbi } from "@bugbounty/shared/contracts-v2";

import { api } from "./api";
import { waitForTransactionReceipt, writeContractAction } from "./wallet";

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
  if (!fn) throw new Error(`Unknown contract function ${functionName}`);
  return args.map((arg, index) => (/^u?int/.test(fn.inputs[index].type) ? BigInt(arg as string) : arg));
}

export async function sendIntent(intent: Intent, account: string) {
  const abi = (intent.contract === "registry" ? bountyRegistryAbi : disputeManagerAbi) as Abi;
  const hash = await writeContractAction({
    address: intent.address as `0x${string}`,
    abi,
    functionName: intent.functionName,
    args: coerceArgs(abi, intent.functionName, intent.args),
    account: account as `0x${string}`,
    value: BigInt(intent.value || "0"),
  });
  const receipt = await waitForTransactionReceipt(hash);
  const block = BigInt(receipt.blockNumber as string);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const status = await api<{ lastBlock: number | null }>("/indexer/sync", { method: "POST" }).catch(() => null);
    if (status?.lastBlock !== null && status?.lastBlock !== undefined && BigInt(status.lastBlock) >= block) return hash;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error("Confirmed on-chain, but the indexer is still catching up. Refresh in a minute.");
}
