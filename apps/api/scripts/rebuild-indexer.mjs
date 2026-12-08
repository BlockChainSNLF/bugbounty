import pg from "pg";

const CHAIN_TABLES = [
  "chain_events", "indexer_state", "contract_owners", "registry_params", "manager_params",
  "companies", "arbitrators", "bounties", "reports", "disputes", "dispute_votes", "credits",
];

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query(`truncate ${CHAIN_TABLES.join(", ")}`);
await client.end();
console.log("Chain tables cleared. The indexer replays from START_BLOCK on its next run.");
