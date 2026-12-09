import pg from "pg";

import { DatabaseService } from "../dist/db/database.service.js";

export const REGISTRY = "0x00000000000000000000000000000000000000aa";
export const MANAGER = "0x00000000000000000000000000000000000000bb";
export const OWNER = "0x00000000000000000000000000000000000000cc";
export const ORIGIN = "http://localhost:3000";

process.env.APP_URL = ORIGIN;
process.env.CHAIN_ID = "11155111";
process.env.RPC_URL = "http://127.0.0.1:1";
process.env.REGISTRY_ADDRESS = REGISTRY;
process.env.DISPUTE_MANAGER_ADDRESS = MANAGER;
process.env.INDEXER_DISABLED = "true";

export async function freshDatabase() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("drop schema public cascade; create schema public;");
  await client.end();
  const db = new DatabaseService();
  await db.onModuleInit();
  return db;
}

let logIndex = 0;

export function event(contract, name, args) {
  logIndex += 1;
  return {
    contract,
    address: contract === "registry" ? REGISTRY : MANAGER,
    name,
    args,
    blockNumber: 100n,
    txHash: `0x${logIndex.toString(16).padStart(64, "0")}`,
    logIndex,
  };
}

export function hoursFromNow(count) {
  return BigInt(Math.floor(Date.now() / 1000) + count * 3600);
}

export function baseEvents({ companies = [], arbitrators = [] } = {}) {
  const zero = "0x0000000000000000000000000000000000000000";
  const events = [
    event("registry", "OwnershipTransferred", { previousOwner: zero, newOwner: OWNER }),
    event("registry", "ArbitratorSet", { arbitrator: MANAGER }),
    event("registry", "ParamsUpdated", { stakeBps: 200, disputeWindow: 259200 }),
    event("manager", "OwnershipTransferred", { previousOwner: zero, newOwner: OWNER }),
    event("manager", "ParamsUpdated", { disputeFee: 10n ** 16n, votingPeriod: 259200, minPanel: 3 }),
    event("manager", "ArbitrableSet", { arbitrable: REGISTRY, allowed: true }),
  ];
  for (const company of companies) events.push(event("registry", "CompanyApproved", { company }));
  arbitrators.forEach((arbitrator, index) => events.push(event("manager", "ArbitratorAdded", { arbitrator, seq: BigInt(index + 1) })));
  return events;
}
