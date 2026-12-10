import { Body, Controller, Delete, Get, Headers, Param, Post } from "@nestjs/common";

import { AuthService } from "../auth/auth.service.js";
import { AdminService } from "./admin.service.js";

@Controller("admin")
export class AdminController {
  constructor(
    private readonly authService: AuthService,
    private readonly adminService: AdminService,
  ) {}

  @Get("overview")
  async overview(@Headers("authorization") authorization?: string) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.overview();
  }

  @Post("companies/:address/approve")
  async approveCompany(@Headers("authorization") authorization: string | undefined, @Param("address") address: string) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.approveCompanyIntent(address);
  }

  @Delete("companies/:address")
  async revokeCompany(@Headers("authorization") authorization: string | undefined, @Param("address") address: string) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.revokeCompanyIntent(address);
  }

  @Post("arbitrators")
  async addArbitrator(@Headers("authorization") authorization: string | undefined, @Body() body: { address?: string }) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.addArbitratorIntent(body?.address);
  }

  @Post("registry-params")
  async registryParams(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.registryParamsIntent(body ?? {});
  }

  @Post("manager-params")
  async managerParams(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.managerParamsIntent(body ?? {});
  }

  @Post("treasury/withdraw")
  async withdrawTreasury(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.treasuryWithdrawIntent(body ?? {});
  }

  @Delete("arbitrators/:address")
  async removeArbitrator(@Headers("authorization") authorization: string | undefined, @Param("address") address: string) {
    await this.authService.requireRole(authorization, ["admin"]);
    return this.adminService.removeArbitratorIntent(address);
  }
}
