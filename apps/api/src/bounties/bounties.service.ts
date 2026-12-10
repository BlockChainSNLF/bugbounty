import { randomBytes } from "node:crypto";

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";

import type { WalletSession } from "@bugbounty/shared";

import { chainConfig, hashText, requireChainConfig } from "../chain/chain.js";
import { registryIntent } from "../chain/intents.js";
import { DatabaseService } from "../db/database.service.js";

const BOUNTY_COLUMNS = `
  b.bounty_id::text as bounty_id,
  b.company,
  cu.alias as company_alias,
  coalesce(m.title, 'Untitled bounty') as title,
  coalesce(m.description, '') as description,
  coalesce(m.out_of_scope, '') as out_of_scope,
  b.reward::text as reward,
  b.dispute_fee::text as dispute_fee,
  b.stake_bps,
  b.dispute_window,
  b.response_window,
  b.escrow::text as escrow,
  b.reserved::text as reserved,
  (b.escrow - b.reserved)::text as free_escrow,
  div((b.reward + b.dispute_fee) * b.stake_bps, 10000)::text as stake,
  (b.escrow - b.reserved >= b.reward + b.dispute_fee) as accepting_reports,
  (select count(*) from reports r where r.bounty_id = b.bounty_id)::int as report_count,
  b.created_tx
`;

const BOUNTY_FROM = `
  from bounties b
  left join bounty_metadata m on m.metadata_hash = b.metadata_hash and m.company = b.company
  left join users cu on cu.address = b.company
`;

// Same bounds as BountyRegistry.MIN_RESPONSE_WINDOW / MAX_RESPONSE_WINDOW.
const MIN_RESPONSE_WINDOW = 60;
const MAX_RESPONSE_WINDOW = 30 * 24 * 60 * 60;

function cleanText(value: unknown, field: string, max: number, required = true) {
  if (typeof value !== "string") {
    if (required) throw new BadRequestException(`${field} is required`);
    return "";
  }
  const text = value.trim();
  if (required && !text) throw new BadRequestException(`${field} is required`);
  if (text.length > max) throw new BadRequestException(`${field} is too long`);
  return text;
}

@Injectable()
export class BountiesService {
  constructor(private readonly db: DatabaseService) {}

  async config() {
    const config = chainConfig();
    const registry = await this.db.query("select stake_bps, dispute_window, arbitrator from registry_params where id = 1");
    const manager = await this.db.query("select dispute_fee::text as dispute_fee, voting_period, min_panel from manager_params where id = 1");
    return {
      chainId: config?.chainId ?? null,
      registry: config?.registry ?? null,
      disputeManager: config?.disputeManager ?? null,
      registryParams: registry.rows[0] ?? null,
      managerParams: manager.rows[0] ?? null,
    };
  }

  async createDraft(session: WalletSession, body: { title?: unknown; description?: unknown; outOfScope?: unknown; rewardWei?: unknown; responseWindowSeconds?: unknown }) {
    if (!session.companyApproved) {
      throw new ForbiddenException("Only approved companies can create bounties");
    }
    const title = cleanText(body.title, "Title", 120);
    const description = cleanText(body.description, "Scope", 5000);
    const outOfScope = cleanText(body.outOfScope, "Out of scope", 5000, false);
    if (typeof body.rewardWei !== "string" || !/^[1-9][0-9]*$/.test(body.rewardWei)) {
      throw new BadRequestException("Reward must be a positive amount in wei");
    }
    const reward = BigInt(body.rewardWei);
    if (reward >= 2n ** 96n) throw new BadRequestException("Reward is too large");
    const responseWindow = Number(body.responseWindowSeconds);
    if (!Number.isInteger(responseWindow) || responseWindow < MIN_RESPONSE_WINDOW || responseWindow > MAX_RESPONSE_WINDOW) {
      throw new BadRequestException("The response deadline must be between 1 minute and 30 days");
    }

    const fee = await this.db.query<{ dispute_fee: string }>("select dispute_fee::text as dispute_fee from manager_params where id = 1");
    if (!fee.rows[0]) throw new BadRequestException("The dispute manager is not indexed yet");
    const config = requireChainConfig();
    const metadataHash = hashText({
      chainId: config.chainId,
      registry: config.registry,
      company: session.address,
      title,
      description,
      outOfScope,
      reward: reward.toString(),
      salt: randomBytes(16).toString("hex"),
    });
    await this.db.query(
      `insert into bounty_metadata (metadata_hash, company, title, description, out_of_scope, reward)
       values ($1, $2, $3, $4, $5, $6)`,
      [metadataHash, session.address, title, description, outOfScope, reward.toString()],
    );
    const value = reward + BigInt(fee.rows[0].dispute_fee);
    return {
      metadataHash,
      intent: registryIntent("createBounty", [reward.toString(), String(responseWindow), metadataHash], value.toString()),
    };
  }

  async listOpen() {
    const result = await this.db.query(
      `select ${BOUNTY_COLUMNS} ${BOUNTY_FROM}
       where b.escrow - b.reserved >= b.reward + b.dispute_fee
       order by b.bounty_id desc
       limit 100`,
    );
    return result.rows;
  }

  async getOne(bountyId: string) {
    if (!/^[0-9]+$/.test(bountyId)) throw new NotFoundException("Bounty not found");
    const result = await this.db.query(`select ${BOUNTY_COLUMNS} ${BOUNTY_FROM} where b.bounty_id = $1`, [bountyId]);
    if (!result.rows[0]) throw new NotFoundException("Bounty not found");
    return result.rows[0];
  }

  async listForCompany(company: string) {
    const bounties = await this.db.query(
      `select ${BOUNTY_COLUMNS} ${BOUNTY_FROM} where b.company = $1 order by b.bounty_id desc limit 100`,
      [company],
    );
    const reports = await this.db.query(
      `select r.report_id::text as report_id, r.bounty_id::text as bounty_id, r.hunter, hu.alias as hunter_alias,
              r.commitment, r.status, r.rounds, r.dispute_deadline, r.response_deadline, r.dispute_id::text as dispute_id, r.tx_hash,
              coalesce(rc.title, 'Untitled report') as title
       from reports r
       join bounties b on b.bounty_id = r.bounty_id
       left join report_contents rc on rc.commitment = r.commitment
       left join users hu on hu.address = r.hunter
       where b.company = $1
       order by r.report_id asc`,
      [company],
    );
    return bounties.rows.map((bounty) => ({
      ...bounty,
      reports: reports.rows.filter((report) => report.bounty_id === bounty.bounty_id),
    }));
  }

  async fundIntent(session: WalletSession, bountyId: string, amountWei: unknown) {
    const bounty = await this.getOne(bountyId);
    if (bounty.company !== session.address) throw new ForbiddenException("Only the bounty's company can fund it");
    if (typeof amountWei !== "string" || !/^[1-9][0-9]*$/.test(amountWei)) throw new BadRequestException("Invalid amount");
    return { intent: registryIntent("fundBounty", [bountyId], amountWei) };
  }

  async withdrawEscrowIntent(session: WalletSession, bountyId: string, amountWei: unknown) {
    const bounty = await this.getOne(bountyId);
    if (bounty.company !== session.address) throw new ForbiddenException("Only the bounty's company can withdraw escrow");
    if (typeof amountWei !== "string" || !/^[1-9][0-9]*$/.test(amountWei)) throw new BadRequestException("Invalid amount");
    if (BigInt(amountWei) > BigInt(bounty.free_escrow)) throw new BadRequestException("Amount exceeds the unreserved escrow");
    return { intent: registryIntent("withdrawFromBounty", [bountyId, amountWei]) };
  }
}
