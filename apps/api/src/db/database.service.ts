import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Pool } from "pg";
import type { PoolClient, QueryResultRow } from "pg";

import { MIGRATIONS } from "./migrations.js";

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is required");
    }

    this.pool = new Pool({ connectionString });
  }

  async onModuleInit() {
    await this.migrate();
  }

  private async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("select pg_advisory_lock(424242)");
      await client.query(
        "create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())",
      );
      const applied = new Set((await client.query<{ id: string }>("select id from schema_migrations")).rows.map((row) => row.id));
      for (const migration of MIGRATIONS) {
        if (applied.has(migration.id)) continue;
        await client.query("begin");
        try {
          await client.query(migration.sql);
          await client.query("insert into schema_migrations (id) values ($1)", [migration.id]);
          await client.query("commit");
          console.log(`Applied migration ${migration.id}`);
        } catch (error) {
          await client.query("rollback");
          throw error;
        }
      }
    } finally {
      await client.query("select pg_advisory_unlock(424242)").catch(() => undefined);
      client.release();
    }
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  async query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) {
    return this.pool.query<T>(text, values);
  }
}
