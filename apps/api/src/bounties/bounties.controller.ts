import { Body, Controller, Get, Headers, Param, Post } from "@nestjs/common";

import { AuthService } from "../auth/auth.service.js";
import { BountiesService } from "./bounties.service.js";

@Controller()
export class BountiesController {
  constructor(
    private readonly authService: AuthService,
    private readonly bountiesService: BountiesService,
  ) {}

  @Get("config")
  config() {
    return this.bountiesService.config();
  }

  @Get("bounties")
  listOpen() {
    return this.bountiesService.listOpen();
  }

  @Get("bounties/mine")
  async listMine(@Headers("authorization") authorization?: string) {
    const session = await this.authService.requireRole(authorization, ["company"]);
    return this.bountiesService.listForCompany(session.address);
  }

  @Post("bounties/drafts")
  async createDraft(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) {
    const session = await this.authService.requireRole(authorization, ["company"]);
    return this.bountiesService.createDraft(session, body ?? {});
  }

  @Get("bounties/:id")
  getOne(@Param("id") id: string) {
    return this.bountiesService.getOne(id);
  }

  @Post("bounties/:id/fund")
  async fund(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { amountWei?: unknown }) {
    const session = await this.authService.requireSession(authorization);
    return this.bountiesService.fundIntent(session, id, body?.amountWei);
  }

  @Post("bounties/:id/withdraw")
  async withdraw(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { amountWei?: unknown }) {
    const session = await this.authService.requireSession(authorization);
    return this.bountiesService.withdrawEscrowIntent(session, id, body?.amountWei);
  }
}
