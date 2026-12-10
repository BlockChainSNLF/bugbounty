import { BadRequestException, Injectable } from "@nestjs/common";
import { isAddress } from "viem";

import { managerIntent, registryIntent } from "../chain/intents.js";
import { DatabaseService } from "../db/database.service.js";

function address(value: unknown) {
  if (typeof value !== "string" || !isAddress(value)) throw new BadRequestException("Invalid address");
  return value.toLowerCase();
}

@Injectable()
export class AdminService {
  constructor(private readonly db: DatabaseService) {}

  approveCompanyIntent(company: unknown) {
    return { intent: registryIntent("approveCompany", [address(company)]) };
  }

  revokeCompanyIntent(company: unknown) {
    return { intent: registryIntent("revokeCompany", [address(company)]) };
  }

  addArbitratorIntent(arbitrator: unknown) {
    return { intent: managerIntent("addArbitrator", [address(arbitrator)]) };
  }

  removeArbitratorIntent(arbitrator: unknown) {
    return { intent: managerIntent("removeArbitrator", [address(arbitrator)]) };
  }

  registryParamsIntent(body: { stakeBps?: unknown; disputeWindow?: unknown }) {
    const stakeBps = Number(body.stakeBps);
    const disputeWindow = Number(body.disputeWindow);
    if (!Number.isInteger(stakeBps) || stakeBps < 100 || stakeBps > 1000) throw new BadRequestException("The stake must be between 1% and 10%");
    if (!Number.isInteger(disputeWindow) || disputeWindow < 60 || disputeWindow > 30 * 24 * 3600) {
      throw new BadRequestException("The dispute window must be between 1 minute and 30 days");
    }
    return { intent: registryIntent("setParams", [String(stakeBps), String(disputeWindow)]) };
  }

  managerParamsIntent(body: { disputeFeeWei?: unknown; votingPeriod?: unknown; minPanel?: unknown }) {
    const fee = typeof body.disputeFeeWei === "string" && /^[1-9][0-9]*$/.test(body.disputeFeeWei) ? BigInt(body.disputeFeeWei) : 0n;
    const votingPeriod = Number(body.votingPeriod);
    const minPanel = Number(body.minPanel);
    if (fee <= 0n || fee > 10n ** 17n) throw new BadRequestException("The dispute fee must be above 0 and at most 0.1 ETH");
    if (!Number.isInteger(votingPeriod) || votingPeriod < 60 || votingPeriod > 30 * 24 * 3600) {
      throw new BadRequestException("The voting period must be between 1 minute and 30 days");
    }
    if (!Number.isInteger(minPanel) || minPanel < 3 || minPanel > 15) throw new BadRequestException("The minimum panel must be between 3 and 15");
    return { intent: managerIntent("setParams", [fee.toString(), String(votingPeriod), String(minPanel)]) };
  }

  async treasuryWithdrawIntent(body: { to?: unknown; amountWei?: unknown }) {
    const to = address(body.to);
    if (typeof body.amountWei !== "string" || !/^[1-9][0-9]*$/.test(body.amountWei)) throw new BadRequestException("Invalid amount");
    const held = await this.db.query<{ amount: string }>("select amount::text as amount from treasury where id = 1");
    if (BigInt(body.amountWei) > BigInt(held.rows[0]?.amount ?? "0")) throw new BadRequestException("Amount exceeds the treasury");
    return { intent: registryIntent("withdrawTreasury", [to, body.amountWei]) };
  }

  async overview() {
    const [companies, arbitrators, bounties, disputes, owners, treasury] = await Promise.all([
      this.db.query("select c.address, c.approved, u.alias from companies c left join users u on u.address = c.address order by c.approved desc, c.address"),
      this.db.query(
        `select a.address, a.since_seq::text as since_seq, a.removed_seq::text as removed_seq, (a.removed_seq = 0) as active, u.alias
         from arbitrators a left join users u on u.address = a.address
         order by (a.removed_seq = 0) desc, a.since_seq`,
      ),
      this.db.query(
        `select b.bounty_id::text as bounty_id, b.company, coalesce(m.title, 'Untitled bounty') as title, b.reward::text as reward,
                b.escrow::text as escrow, b.reserved::text as reserved,
                (select count(*) from reports r where r.bounty_id = b.bounty_id)::int as report_count
         from bounties b left join bounty_metadata m on m.metadata_hash = b.metadata_hash and m.company = b.company
         order by b.bounty_id desc limit 50`,
      ),
      this.db.query(
        `select d.dispute_id::text as dispute_id, d.ruling, d.upheld, d.dismissed, d.quorum, d.deadline, d.hunter,
                coalesce(m.title, 'Untitled bounty') as bounty_title
         from disputes d
         join reports r on r.report_id = d.report_id
         join bounties b on b.bounty_id = r.bounty_id
         left join bounty_metadata m on m.metadata_hash = b.metadata_hash and m.company = b.company
         order by d.dispute_id desc limit 50`,
      ),
      this.db.query("select contract, owner from contract_owners"),
      this.db.query<{ amount: string }>("select amount::text as amount from treasury where id = 1"),
    ]);
    return {
      companies: companies.rows,
      arbitrators: arbitrators.rows,
      bounties: bounties.rows,
      disputes: disputes.rows,
      owners: owners.rows,
      treasury: treasury.rows[0]?.amount ?? "0",
    };
  }
}
