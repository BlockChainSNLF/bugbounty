import { createReadStream } from "node:fs";

import { Body, Controller, Get, Headers, Param, Post, Res, StreamableFile } from "@nestjs/common";
import type { Response } from "express";

import { AuthService } from "../auth/auth.service.js";
import { ReportsService } from "./reports.service.js";

@Controller("reports")
export class ReportsController {
  constructor(
    private readonly authService: AuthService,
    private readonly reportsService: ReportsService,
  ) {}

  @Post()
  async create(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.createDraft(session, body ?? {});
  }

  @Get("mine")
  async listMine(@Headers("authorization") authorization?: string) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.listMine(session.address);
  }

  @Get(":commitment")
  async getOne(@Headers("authorization") authorization: string | undefined, @Param("commitment") commitment: string) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.getForViewer(session, commitment);
  }

  @Get(":commitment/files/:fileId")
  async downloadFile(
    @Headers("authorization") authorization: string | undefined,
    @Param("commitment") commitment: string,
    @Param("fileId") fileId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.authService.requireSession(authorization);
    const file = await this.reportsService.getFileForViewer(session, commitment, fileId);
    res.setHeader("Content-Type", file.mime_type);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(file.file_name)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return new StreamableFile(createReadStream(file.storage_path));
  }

  @Post(":commitment/submit")
  async submit(@Headers("authorization") authorization: string | undefined, @Param("commitment") commitment: string) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.submitIntent(session, commitment);
  }

  @Post(":commitment/accept")
  async accept(@Headers("authorization") authorization: string | undefined, @Param("commitment") commitment: string) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.acceptIntent(session, commitment);
  }

  @Post(":commitment/reject")
  async reject(
    @Headers("authorization") authorization: string | undefined,
    @Param("commitment") commitment: string,
    @Body() body: { reason?: unknown },
  ) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.rejectIntent(session, commitment, body?.reason);
  }

  @Post(":commitment/dispute")
  async dispute(
    @Headers("authorization") authorization: string | undefined,
    @Param("commitment") commitment: string,
    @Body() body: { evidence?: unknown },
  ) {
    const session = await this.authService.requireSession(authorization);
    return this.reportsService.disputeIntent(session, commitment, body?.evidence);
  }

  @Post(":commitment/finalize")
  async finalize(@Headers("authorization") authorization: string | undefined, @Param("commitment") commitment: string) {
    await this.authService.requireSession(authorization);
    return this.reportsService.finalizeIntent(commitment);
  }
}
