import { Body, Controller, Get, Headers, Param, Post } from "@nestjs/common";

import { AuthService } from "../auth/auth.service.js";
import { DisputesService } from "./disputes.service.js";

@Controller("disputes")
export class DisputesController {
  constructor(
    private readonly authService: AuthService,
    private readonly disputesService: DisputesService,
  ) {}

  @Get()
  async list(@Headers("authorization") authorization: string | undefined) {
    const session = await this.authService.requireRole(authorization, ["arbitrator", "admin"]);
    return this.disputesService.listFor(session);
  }

  @Get(":id")
  async getOne(
    @Headers("authorization") authorization: string | undefined,
    @Param("id") id: string,
  ) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.getForViewer(id, session);
  }

  @Post(":id/vote-intent")
  async voteIntent(
    @Headers("authorization") authorization: string | undefined,
    @Param("id") id: string,
    @Body() body: { voteResult: number },
  ) {
    const session = await this.authService.requireRole(authorization, ["arbitrator", "admin"]);
    return this.disputesService.buildVoteIntent(id, session.address, body.voteResult);
  }

  @Post(":id/finalize-intent")
  async finalizeIntent(
    @Headers("authorization") authorization: string | undefined,
    @Param("id") id: string,
  ) {
    const session = await this.authService.requireRole(authorization, ["arbitrator", "admin"]);
    return this.disputesService.buildFinalizeIntent(id, session.address);
  }
}
