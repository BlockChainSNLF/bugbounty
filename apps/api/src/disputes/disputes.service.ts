import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";

import type { WalletSession } from "@bugbounty/shared";

import { eligibleVoter, managerIntent } from "../chain/intents.js";
import { DatabaseService } from "../db/database.service.js";

type DisputeRow = {
  dispute_id: string;
  report_id: string;
  hunter: string;
  company: string;
  ruling: string;
  deadline: string;
  quorum: number;
  upheld: number;
  dismissed: number;
  can_vote: boolean;
  my_vote: boolean | null;
  my_fee_claimed: boolean | null;
};

const DISPUTE_SELECT = `
  select d.dispute_id::text as dispute_id, d.report_id::text as report_id, d.hunter, d.company,
         hu.alias as hunter_alias, cu.alias as company_alias,
         d.eligible, d.quorum, d.deadline, d.upheld, d.dismissed, d.ruling, d.pot::text as pot,
         e.body as evidence,
         rc.commitment, coalesce(rc.title, 'Untitled report') as report_title, rc.description as report_description, rc.poc as report_poc,
         coalesce(m.title, 'Untitled bounty') as bounty_title,
         r.status as report_status, r.rounds,
         ${eligibleVoter("$1")} as can_vote,
         v.upheld as my_vote, v.fee_claimed as my_fee_claimed
  from disputes d
  join reports r on r.report_id = d.report_id
  join bounties b on b.bounty_id = r.bounty_id
  left join bounty_metadata m on m.metadata_hash = b.metadata_hash and m.company = b.company
  left join report_contents rc on rc.commitment = r.commitment
  left join dispute_evidence e on e.evidence_hash = d.evidence_hash
  left join dispute_votes v on v.dispute_id = d.dispute_id and v.arbitrator = $1
  left join users hu on hu.address = d.hunter
  left join users cu on cu.address = d.company
`;

@Injectable()
export class DisputesService {
  constructor(private readonly db: DatabaseService) {}

  async listFor(session: WalletSession) {
    const filter = session.isAdmin ? "" : `where ${eligibleVoter("$1")}`;
    const result = await this.db.query<DisputeRow>(`${DISPUTE_SELECT} ${filter} order by d.dispute_id desc limit 100`, [session.address]);
    return this.withVotes(result.rows);
  }

  async getForViewer(session: WalletSession, disputeId: string) {
    const dispute = await this.load(session.address, disputeId);
    if (!session.isAdmin && dispute.hunter !== session.address && dispute.company !== session.address && !dispute.can_vote) {
      throw new ForbiddenException("You are not a participant in this dispute");
    }
    const [withVotes] = await this.withVotes([dispute]);
    return withVotes;
  }

  async voteIntent(session: WalletSession, disputeId: string, upheld: unknown) {
    if (typeof upheld !== "boolean") throw new BadRequestException("Choose a side");
    const dispute = await this.load(session.address, disputeId);
    if (!dispute.can_vote) throw new ForbiddenException("You are not eligible to vote on this dispute");
    if (dispute.ruling !== "NONE") throw new BadRequestException("This dispute is already resolved");
    if (dispute.my_vote !== null) throw new BadRequestException("You already voted");
    if (new Date(dispute.deadline).getTime() < Date.now()) throw new BadRequestException("Voting is closed");
    return { intent: managerIntent("vote", [disputeId, upheld]) };
  }

  async resolveIntent(session: WalletSession, disputeId: string) {
    const dispute = await this.load(session.address, disputeId);
    if (dispute.ruling !== "NONE") throw new BadRequestException("This dispute is already resolved");
    const decided = dispute.upheld >= dispute.quorum || dispute.dismissed >= dispute.quorum;
    if (!decided && new Date(dispute.deadline).getTime() >= Date.now()) {
      throw new BadRequestException("Voting is still open and no side has reached the quorum");
    }
    return { intent: managerIntent("resolve", [disputeId]) };
  }

  async claimIntent(session: WalletSession, disputeId: string) {
    const dispute = await this.load(session.address, disputeId);
    if (dispute.ruling !== "UPHELD" && dispute.ruling !== "DISMISSED") throw new BadRequestException("There is no fee to claim for this dispute");
    if (dispute.my_vote === null) throw new ForbiddenException("Only arbitrators who voted can claim the fee");
    if (dispute.my_fee_claimed) throw new BadRequestException("You already claimed this fee");
    return { intent: managerIntent("claimFee", [disputeId]) };
  }

  private async load(actor: string, disputeId: string) {
    if (!/^[0-9]+$/.test(disputeId)) throw new NotFoundException("Dispute not found");
    const result = await this.db.query<DisputeRow>(`${DISPUTE_SELECT} where d.dispute_id = $2`, [actor, disputeId]);
    if (!result.rows[0]) throw new NotFoundException("Dispute not found");
    return result.rows[0];
  }

  private async withVotes<T extends { dispute_id: string }>(rows: T[]) {
    if (!rows.length) return [];
    const votes = await this.db.query<{ dispute_id: string; arbitrator: string; alias: string | null; upheld: boolean }>(
      `select v.dispute_id::text as dispute_id, v.arbitrator, u.alias, v.upheld
       from dispute_votes v left join users u on u.address = v.arbitrator
       where v.dispute_id = any($1::bigint[])`,
      [rows.map((row) => row.dispute_id)],
    );
    return rows.map((row) => ({ ...row, votes: votes.rows.filter((vote) => vote.dispute_id === row.dispute_id) }));
  }
}
