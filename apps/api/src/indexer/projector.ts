import type { PoolClient } from "pg";

import { registryReportStatusLabels, rulingLabels } from "@bugbounty/shared";

export type DecodedEvent = {
  contract: "registry" | "manager";
  address: string;
  name: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  txHash: string;
  logIndex: number;
};

const lower = (value: unknown) => String(value).toLowerCase();
const num = (value: unknown) => String(value);
const timestamp = (value: unknown) => new Date(Number(value) * 1000).toISOString();

async function addToTreasury(db: PoolClient, amount: string) {
  await db.query(
    `insert into treasury (id, amount) values (1, $1)
     on conflict (id) do update set amount = treasury.amount + excluded.amount`,
    [amount],
  );
}

export async function project(db: PoolClient, event: DecodedEvent) {
  const a = event.args;
  switch (`${event.contract}.${event.name}`) {
    case "registry.OwnershipTransferred":
    case "manager.OwnershipTransferred":
      await db.query(
        `insert into contract_owners (contract, owner) values ($1, $2)
         on conflict (contract) do update set owner = excluded.owner`,
        [event.address, lower(a.newOwner)],
      );
      return;
    case "registry.OwnershipTransferStarted":
    case "manager.OwnershipTransferStarted":
    case "manager.ArbitrableSet":
      return;
    case "registry.ParamsUpdated":
      await db.query(
        `insert into registry_params (id, stake_bps, dispute_window) values (1, $1, $2)
         on conflict (id) do update set stake_bps = excluded.stake_bps, dispute_window = excluded.dispute_window`,
        [Number(a.stakeBps), Number(a.disputeWindow)],
      );
      return;
    case "registry.ArbitratorSet":
      await db.query(
        `insert into registry_params (id, stake_bps, dispute_window, arbitrator) values (1, 0, 0, $1)
         on conflict (id) do update set arbitrator = excluded.arbitrator`,
        [lower(a.arbitrator)],
      );
      return;
    case "registry.CompanyApproved":
    case "registry.CompanyRevoked":
      await db.query(
        `insert into companies (address, approved) values ($1, $2)
         on conflict (address) do update set approved = excluded.approved`,
        [lower(a.company), event.name === "CompanyApproved"],
      );
      return;
    case "registry.BountyCreated":
      await db.query(
        `insert into bounties (bounty_id, company, arbitrator, metadata_hash, reward, dispute_fee, stake_bps, dispute_window, response_window, created_block, created_tx)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          num(a.bountyId), lower(a.company), lower(a.arbitrator), lower(a.metadataHash), num(a.reward),
          num(a.disputeFee), Number(a.stakeBps), Number(a.disputeWindow), Number(a.responseWindow),
          num(event.blockNumber), event.txHash,
        ],
      );
      return;
    case "registry.EscrowUpdated":
      await db.query("update bounties set escrow = $2, reserved = $3 where bounty_id = $1", [num(a.bountyId), num(a.escrow), num(a.reserved)]);
      return;
    case "registry.ReportSubmitted":
      await db.query(
        `insert into reports (report_id, bounty_id, hunter, commitment, stake, status, response_deadline, tx_hash)
         values ($1, $2, $3, $4, $5, 'PENDING', $6, $7)`,
        [num(a.reportId), num(a.bountyId), lower(a.hunter), lower(a.commitment), num(a.stake), timestamp(a.responseDeadline), event.txHash],
      );
      return;
    case "registry.ReportAccepted":
      await db.query("update reports set status = 'ACCEPTED', dispute_deadline = null where report_id = $1", [num(a.reportId)]);
      return;
    case "registry.ReportRejected":
      await db.query("update reports set status = 'REJECTED', dispute_deadline = $2 where report_id = $1", [num(a.reportId), timestamp(a.disputeDeadline)]);
      return;
    case "registry.ReportDisputed":
      await db.query(
        "update reports set status = 'DISPUTED', rounds = $2, dispute_id = $3, dispute_deadline = null where report_id = $1",
        [num(a.reportId), Number(a.round), num(a.disputeId)],
      );
      return;
    case "registry.RejectionFinalized":
      await db.query("update reports set status = 'REJECTION_FINAL', dispute_deadline = null where report_id = $1", [num(a.reportId)]);
      await addToTreasury(db, num(a.stakeToTreasury));
      return;
    case "registry.Ruled": {
      const status = registryReportStatusLabels[Number(a.newStatus)];
      const deadline = Number(a.newDisputeDeadline) > 0 ? timestamp(a.newDisputeDeadline) : null;
      await db.query("update reports set status = $2, dispute_deadline = $3 where report_id = $1", [num(a.reportId), status, deadline]);
      if (status === "REJECTION_FINAL") {
        // A DISMISSED ruling sends the stake to the treasury, same as finalizeRejection.
        const stake = await db.query<{ stake: string }>("select stake::text as stake from reports where report_id = $1", [num(a.reportId)]);
        if (stake.rows[0]) await addToTreasury(db, stake.rows[0].stake);
      }
      return;
    }
    case "registry.TreasuryWithdrawn": {
      await addToTreasury(db, `-${num(a.amount)}`);
      return;
    }
    case "registry.Credited":
    case "manager.Credited":
      await db.query(
        `insert into credits (contract, account, amount) values ($1, $2, $3)
         on conflict (contract, account) do update set amount = credits.amount + excluded.amount`,
        [event.address, lower(a.account), num(a.amount)],
      );
      return;
    case "registry.Withdrawn":
    case "manager.Withdrawn":
      await db.query("update credits set amount = amount - $3 where contract = $1 and account = $2", [event.address, lower(a.account), num(a.amount)]);
      return;
    case "manager.ParamsUpdated":
      await db.query(
        `insert into manager_params (id, dispute_fee, voting_period, min_panel) values (1, $1, $2, $3)
         on conflict (id) do update set dispute_fee = excluded.dispute_fee, voting_period = excluded.voting_period, min_panel = excluded.min_panel`,
        [num(a.disputeFee), Number(a.votingPeriod), Number(a.minPanel)],
      );
      return;
    case "manager.ArbitratorAdded":
      await db.query(
        `insert into arbitrators (address, since_seq, removed_seq) values ($1, $2, 0)
         on conflict (address) do update set since_seq = excluded.since_seq, removed_seq = 0`,
        [lower(a.arbitrator), num(a.seq)],
      );
      return;
    case "manager.ArbitratorRemoved":
      await db.query("update arbitrators set removed_seq = $2 where address = $1", [lower(a.arbitrator), num(a.seq)]);
      return;
    case "manager.DisputeCreated":
      await db.query(
        `insert into disputes (dispute_id, report_id, hunter, company, evidence_hash, opened_seq, eligible, quorum, deadline, pot)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          num(a.disputeId), num(a.reportId), lower(a.hunter), lower(a.company), lower(a.evidenceHash),
          num(a.openedSeq), Number(a.eligible), Number(a.quorum), timestamp(a.deadline), num(a.pot),
        ],
      );
      return;
    case "manager.VoteCast":
      await db.query("insert into dispute_votes (dispute_id, arbitrator, upheld) values ($1, $2, $3)", [num(a.disputeId), lower(a.arbitrator), Boolean(a.upheld)]);
      await db.query(
        `update disputes set upheld = upheld + $2, dismissed = dismissed + $3 where dispute_id = $1`,
        [num(a.disputeId), a.upheld ? 1 : 0, a.upheld ? 0 : 1],
      );
      return;
    case "manager.DisputeResolved":
      await db.query("update disputes set ruling = $2 where dispute_id = $1", [num(a.disputeId), rulingLabels[Number(a.ruling)]]);
      return;
    case "manager.FeeClaimed":
      await db.query("update dispute_votes set fee_claimed = true where dispute_id = $1 and arbitrator = $2", [num(a.disputeId), lower(a.arbitrator)]);
      return;
    default:
      throw new Error(`No projection for ${event.contract}.${event.name}`);
  }
}
