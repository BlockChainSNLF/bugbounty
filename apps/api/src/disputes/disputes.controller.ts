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
  async list(@Headers("authorization") authorization?: string) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.listFor(session);
  }

  @Get(":id")
  async getOne(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.getForViewer(session, id);
  }

  @Post(":id/vote")
  async vote(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { upheld?: unknown }) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.voteIntent(session, id, body?.upheld);
  }

  @Post(":id/resolve")
  async resolve(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.resolveIntent(session, id);
  }

  @Post(":id/claim")
  async claim(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) {
    const session = await this.authService.requireSession(authorization);
    return this.disputesService.claimIntent(session, id);
  }
}
