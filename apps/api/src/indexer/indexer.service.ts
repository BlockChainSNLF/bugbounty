import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { decodeEventLog } from "viem";
import type { Log } from "viem";

import { bountyRegistryAbi, disputeManagerAbi } from "@bugbounty/shared";

import { chainConfig, publicClient } from "../chain/chain.js";
import type { ChainConfig } from "../chain/chain.js";
import { DatabaseService } from "../db/database.service.js";
import { project } from "./projector.js";
import type { DecodedEvent } from "./projector.js";

const LOCK_ID = 777001;

function jsonArgs(args: Record<string, unknown>) {
  return JSON.parse(JSON.stringify(args, (_key, value) => (typeof value === "bigint" ? value.toString() : value)));
}

export async function applyChunk(db: DatabaseService, events: DecodedEvent[], to: bigint) {
  await db.transaction(async (tx) => {
    await tx.query("select pg_advisory_xact_lock($1)", [LOCK_ID]);
    const current = await tx.query<{ last_block: string }>("select last_block from indexer_state where id = 1");
    if (current.rows[0] && BigInt(current.rows[0].last_block) >= to) {
      return;
    }
    for (const event of events) {
      const inserted = await tx.query(
        `insert into chain_events (tx_hash, log_index, block_number, contract, event_name, args)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (tx_hash, log_index) do nothing`,
        [event.txHash, event.logIndex, String(event.blockNumber), event.address, event.name, jsonArgs(event.args)],
      );
      if (inserted.rowCount === 1) {
        await project(tx, event);
      }
    }
    await tx.query(
      `insert into indexer_state (id, last_block, status, error, updated_at) values (1, $1, 'ok', null, now())
       on conflict (id) do update set last_block = excluded.last_block, status = 'ok', error = null, updated_at = now()`,
      [String(to)],
    );
  });
}

@Injectable()
export class IndexerService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private lastHead: bigint | null = null;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    const config = chainConfig();
    if (!config || process.env.INDEXER_DISABLED === "true") {
      return;
    }
    const loop = async () => {
      await this.sync().catch(() => undefined);
      this.timer = setTimeout(loop, config.intervalMs);
    };
    this.timer = setTimeout(loop, 0);
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  async status() {
    const config = chainConfig();
    const state = await this.db.query<{ last_block: string; status: string; error: string | null; updated_at: string }>(
      "select last_block, status, error, updated_at from indexer_state where id = 1",
    );
    const row = state.rows[0];
    return {
      configured: Boolean(config),
      lastBlock: row ? Number(row.last_block) : null,
      head: this.lastHead === null ? null : Number(this.lastHead),
      status: row?.status ?? "starting",
      error: row?.error ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  }

  sync() {
    if (!this.running) {
      this.running = this.tick().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async tick() {
    const config = chainConfig();
    if (!config) return;
    try {
      await this.catchUp(config);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error("indexer stalled:", detail);
      const message = detail.replace(/https?:\/\/\S+/g, "[rpc]").split("\n")[0];
      await this.db.query(
        `insert into indexer_state (id, last_block, status, error, updated_at) values (1, $1, 'stalled', $2, now())
         on conflict (id) do update set status = 'stalled', error = excluded.error, updated_at = now()`,
        [String(config.startBlock - 1n), message.slice(0, 2000)],
      );
    }
  }

  private async catchUp(config: ChainConfig) {
    const client = publicClient(config);
    const head = await client.getBlockNumber();
    this.lastHead = head;
    const safe = head - config.confirmations;
    const state = await this.db.query<{ last_block: string }>("select last_block from indexer_state where id = 1");
    let from = state.rows[0] ? BigInt(state.rows[0].last_block) + 1n : config.startBlock;

    for (let chunk = 0; chunk < config.maxChunks && from <= safe; chunk += 1) {
      const to = from + config.maxRange - 1n < safe ? from + config.maxRange - 1n : safe;
      const logs = await client.getLogs({ address: [config.registry, config.disputeManager], fromBlock: from, toBlock: to });
      const ordered = [...logs].sort((left, right) =>
        left.blockNumber === right.blockNumber
          ? Number(left.logIndex) - Number(right.logIndex)
          : left.blockNumber! < right.blockNumber! ? -1 : 1,
      );
      const events = ordered.map((log) => this.decode(config, log));

      await applyChunk(this.db, events, to);
      from = to + 1n;
    }
  }

  private decode(config: ChainConfig, log: Log): DecodedEvent {
    const address = log.address.toLowerCase();
    const contract = address === config.registry ? "registry" : address === config.disputeManager ? "manager" : null;
    if (!contract) {
      throw new Error(`Log from unexpected address ${address}`);
    }
    const decoded = decodeEventLog({
      abi: contract === "registry" ? bountyRegistryAbi : disputeManagerAbi,
      data: log.data,
      topics: log.topics,
      strict: true,
    });
    return {
      contract,
      address,
      name: decoded.eventName,
      args: (decoded.args ?? {}) as Record<string, unknown>,
      blockNumber: log.blockNumber!,
      txHash: log.transactionHash!,
      logIndex: Number(log.logIndex),
    };
  }
}
