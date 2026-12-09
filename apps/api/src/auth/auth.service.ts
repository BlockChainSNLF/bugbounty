import { createHash, randomBytes } from "node:crypto";

import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { getAddress, isAddress, isHex, recoverMessageAddress } from "viem";
import { createSiweMessage } from "viem/siwe";

import type { Role, WalletSession } from "@bugbounty/shared";

import { chainConfig } from "../chain/chain.js";
import { DatabaseService } from "../db/database.service.js";
import { parseBearer } from "../common/session.js";

const NONCE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function allowedOrigins() {
  return [process.env.APP_URL, process.env.ADMIN_APP_URL].filter((value): value is string => Boolean(value));
}

@Injectable()
export class AuthService {
  constructor(private readonly db: DatabaseService) {}

  async createNonce(rawAddress: string, origin?: string) {
    if (typeof rawAddress !== "string" || !isAddress(rawAddress)) {
      throw new BadRequestException("Invalid address");
    }
    const address = rawAddress.toLowerCase();
    const site = this.signInSite(origin);
    const nonce = randomBytes(16).toString("hex");
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + NONCE_TTL_MS);
    const message = createSiweMessage({
      address: getAddress(address),
      chainId: Number(process.env.CHAIN_ID ?? 11155111),
      domain: site.host,
      uri: site.origin,
      nonce,
      version: "1",
      issuedAt,
      expirationTime: expiresAt,
      statement: "Sign in to BugBounty Grid.",
    });
    await this.db.query("delete from auth_nonces where expires_at < now()");
    await this.db.query(
      `insert into auth_nonces (address, nonce, message, expires_at)
       values ($1, $2, $3, $4)
       on conflict (address) do update
         set nonce = excluded.nonce, message = excluded.message, expires_at = excluded.expires_at`,
      [address, nonce, message, expiresAt],
    );
    return { nonce, message };
  }

  async verify(rawAddress: string, signature: string) {
    if (typeof rawAddress !== "string" || !isAddress(rawAddress) || typeof signature !== "string" || !isHex(signature)) {
      throw new BadRequestException("Invalid address or signature");
    }
    const address = rawAddress.toLowerCase();
    const pending = await this.db.query<{ nonce: string; message: string }>(
      "select nonce, message from auth_nonces where address = $1 and expires_at > now()",
      [address],
    );
    const entry = pending.rows[0];
    if (!entry) {
      throw new UnauthorizedException("Nonce not found or expired");
    }

    let recovered: string;
    try {
      recovered = await recoverMessageAddress({ message: entry.message, signature });
    } catch {
      throw new UnauthorizedException("Invalid signature");
    }
    if (recovered.toLowerCase() !== address) {
      throw new UnauthorizedException("Signature does not match address");
    }

    const consumed = await this.db.query(
      "delete from auth_nonces where address = $1 and nonce = $2",
      [address, entry.nonce],
    );
    if (consumed.rowCount !== 1) {
      throw new UnauthorizedException("Nonce already used");
    }

    await this.db.query("insert into users (address) values ($1) on conflict (address) do nothing", [address]);

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await this.db.query(
      "insert into auth_sessions (token_hash, address, expires_at) values ($1, $2, $3)",
      [hashToken(token), address, expiresAt],
    );

    const session = await this.loadSession(token);
    if (!session) {
      throw new UnauthorizedException("Could not create session");
    }
    return { ...session, expiresAt: expiresAt.toISOString() };
  }

  async logout(authHeader?: string) {
    const token = parseBearer(authHeader);
    await this.db.query(
      "update auth_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null",
      [hashToken(token)],
    );
    return { ok: true };
  }

  async requireSession(authHeader?: string) {
    const token = parseBearer(authHeader);
    const session = await this.loadSession(token);
    if (!session) {
      throw new UnauthorizedException("Invalid session");
    }
    return session;
  }

  async me(authHeader?: string) {
    return this.requireSession(authHeader);
  }

  async updateProfile(authHeader: string | undefined, alias: string | null) {
    const session = await this.requireSession(authHeader);
    const normalizedAlias = typeof alias === "string" && alias.trim() ? alias.trim().slice(0, 40) : null;
    await this.db.query("update users set alias = $2 where address = $1", [session.address, normalizedAlias]);
    return { ...session, alias: normalizedAlias };
  }

  async requireRole(authHeader: string | undefined, roles: Role[]) {
    const session = await this.requireSession(authHeader);
    if (!session.isAdmin && !roles.includes(session.role)) {
      throw new ForbiddenException("Insufficient role");
    }
    return session;
  }

  private async loadSession(token: string): Promise<WalletSession | undefined> {
    const registry = chainConfig()?.registry ?? "";
    const result = await this.db.query<{ address: string; alias: string | null; is_owner: boolean; is_company: boolean; is_arbitrator: boolean }>(
      `select s.address,
              u.alias,
              exists (select 1 from contract_owners o where o.contract = $2 and o.owner = s.address) as is_owner,
              coalesce((select c.approved from companies c where c.address = s.address), false) as is_company,
              exists (select 1 from arbitrators a where a.address = s.address and a.removed_seq = 0) as is_arbitrator
       from auth_sessions s
       left join users u on u.address = s.address
       where s.token_hash = $1
         and s.revoked_at is null
         and s.expires_at > now()`,
      [hashToken(token), registry],
    );
    const row = result.rows[0];
    if (!row) {
      return undefined;
    }
    const role: Role = row.is_owner ? "admin" : row.is_company ? "company" : row.is_arbitrator ? "arbitrator" : "hunter";
    return {
      token,
      address: row.address,
      role,
      isAdmin: row.is_owner,
      companyApproved: row.is_company,
      alias: row.alias ?? null,
    };
  }

  private signInSite(origin?: string) {
    const allowed = allowedOrigins();
    const chosen = origin && allowed.includes(origin) ? origin : allowed[0] ?? "http://localhost:3000";
    const url = new URL(chosen);
    return { origin: url.origin, host: url.host };
  }

}
