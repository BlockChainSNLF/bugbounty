import { Body, Controller, Get, Headers, Patch, Post } from "@nestjs/common";

import { AuthService } from "./auth.service.js";

@Controller()
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post("auth/wallet/nonce")
  nonce(@Body() body: { address: string }, @Headers("origin") origin?: string) {
    return this.authService.createNonce(body?.address, origin);
  }

  @Post("auth/wallet/verify")
  verify(@Body() body: { address: string; signature: string }) {
    return this.authService.verify(body?.address, body?.signature);
  }

  @Post("auth/logout")
  logout(@Headers("authorization") authorization?: string) {
    return this.authService.logout(authorization);
  }

  @Get("me")
  async me(@Headers("authorization") authorization?: string) {
    return this.authService.me(authorization);
  }

  @Patch("me")
  async updateProfile(
    @Body() body: { alias?: string | null },
    @Headers("authorization") authorization?: string,
  ) {
    return this.authService.updateProfile(authorization, body.alias ?? null);
  }
}
