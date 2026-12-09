import { createPublicClient, encodeAbiParameters, http, keccak256, toHex } from "viem";
import type { PublicClient } from "viem";

import { bountyRegistryAbi, disputeManagerAbi } from "@bugbounty/shared";

export type ChainConfig = {
  chainId: number;
  rpcUrl: string;
  registry: `0x${string}`;
  disputeManager: `0x${string}`;
  startBlock: bigint;
  confirmations: bigint;
  maxRange: bigint;
  maxChunks: number;
  intervalMs: number;
};

export function chainConfig(): ChainConfig | null {
  const rpcUrl = process.env.RPC_URL;
  const registry = process.env.REGISTRY_ADDRESS?.toLowerCase();
  const disputeManager = process.env.DISPUTE_MANAGER_ADDRESS?.toLowerCase();
  if (!rpcUrl || !registry || !disputeManager) {
    return null;
  }
  return {
    chainId: Number(process.env.CHAIN_ID ?? 11155111),
    rpcUrl,
    registry: registry as `0x${string}`,
    disputeManager: disputeManager as `0x${string}`,
    startBlock: BigInt(process.env.START_BLOCK ?? 0),
    confirmations: BigInt(process.env.CONFIRMATIONS ?? 2),
    maxRange: BigInt(process.env.MAX_LOG_RANGE ?? 9),
    maxChunks: Number(process.env.MAX_CHUNKS_PER_SYNC ?? 20),
    intervalMs: Number(process.env.SYNC_INTERVAL_MS ?? 15000),
  };
}

export function requireChainConfig(): ChainConfig {
  const config = chainConfig();
  if (!config) {
    throw new Error("RPC_URL, REGISTRY_ADDRESS and DISPUTE_MANAGER_ADDRESS are required");
  }
  return config;
}

let client: PublicClient | null = null;

export function publicClient(config: ChainConfig): PublicClient {
  if (!client) {
    client = createPublicClient({ transport: http(config.rpcUrl) });
  }
  return client;
}

export const platformAbi = [...bountyRegistryAbi, ...disputeManagerAbi];

export function reportCommitment(config: ChainConfig, bountyId: bigint, author: string, contentHash: `0x${string}`) {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }],
      [BigInt(config.chainId), config.registry, bountyId, author as `0x${string}`, contentHash],
    ),
  );
}

export function hashText(value: unknown) {
  return keccak256(toHex(JSON.stringify(value)));
}
