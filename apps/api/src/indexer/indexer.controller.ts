import { Controller, Get, Headers, Post } from "@nestjs/common";

import { AuthService } from "../auth/auth.service.js";
import { managerIntent, registryIntent } from "../chain/intents.js";
import { DatabaseService } from "../db/database.service.js";
import { IndexerService } from "./indexer.service.js";

@Controller()
export class IndexerController {
  constructor(
    private readonly authService: AuthService,
    private readonly indexer: IndexerService,
    private readonly db: DatabaseService,
  ) {}

  @Get("indexer/status")
  status() {
    return this.indexer.status();
  }

  @Post("indexer/sync")
  async sync(@Headers("authorization") authorization?: string) {
    await this.authService.requireSession(authorization);
    await this.indexer.sync();
    return this.indexer.status();
  }

  @Get("credits/mine")
  async credits(@Headers("authorization") authorization?: string) {
    const session = await this.authService.requireSession(authorization);
    const rows = await this.db.query<{ contract: string; amount: string }>(
      "select contract, amount::text as amount from credits where account = $1 and amount > 0",
      [session.address],
    );
    return rows.rows.map((row) => {
      const registry = registryIntent("withdraw", []);
      const intent = row.contract === registry.address ? registry : managerIntent("withdraw", []);
      return { contract: intent.contract, amount: row.amount, intent };
    });
  }
}
