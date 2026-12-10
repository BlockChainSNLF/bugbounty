import { randomBytes } from "node:crypto";

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";

import {
  ALLOWED_ATTACHMENT_MIME,
  MAX_ATTACHMENTS_PER_REPORT,
  MAX_ATTACHMENT_BYTES,
  base64ByteLength,
  buildReportHash,
  isAllowedAttachmentMime,
} from "@bugbounty/shared";
import type { WalletSession } from "@bugbounty/shared";

import { hashText, reportCommitment, requireChainConfig } from "../chain/chain.js";
import { eligibleVoter, registryIntent } from "../chain/intents.js";
import { DatabaseService } from "../db/database.service.js";
import { StorageService } from "../storage/storage.service.js";

type AttachmentDto = { fileName: string; mimeType: string; contentBase64: string };

type ReportRow = {
  commitment: string;
  bounty_id: string;
  author: string;
  title: string;
  description: string;
  poc: string;
  content_hash: string;
  company: string;
  bounty_title: string;
  report_id: string | null;
  status: string;
  rounds: number | null;
  dispute_deadline: string | null;
  response_deadline: string | null;
  dispute_id: string | null;
  tx_hash: string | null;
  dispute_fee: string;
  stake: string;
};

const MAX_ROUNDS = 2;

const REPORT_SELECT = `
  select rc.commitment, rc.bounty_id::text as bounty_id, rc.author, rc.title, rc.description, rc.poc, rc.content_hash,
         rc.created_at, au.alias as author_alias,
         b.company, cu.alias as company_alias, coalesce(m.title, 'Untitled bounty') as bounty_title,
         r.report_id::text as report_id, coalesce(r.status, 'UNCONFIRMED') as status, r.rounds, r.dispute_deadline, r.response_deadline,
         r.dispute_id::text as dispute_id, r.tx_hash,
         b.dispute_fee::text as dispute_fee,
         div((b.reward + b.dispute_fee) * b.stake_bps, 10000)::text as stake
  from report_contents rc
  join bounties b on b.bounty_id = rc.bounty_id
  left join bounty_metadata m on m.metadata_hash = b.metadata_hash and m.company = b.company
  left join reports r on r.commitment = rc.commitment
  left join users au on au.address = rc.author
  left join users cu on cu.address = b.company
`;

function cleanText(value: unknown, field: string, max: number) {
  if (typeof value !== "string" || !value.trim()) throw new BadRequestException(`${field} is required`);
  if (value.length > max) throw new BadRequestException(`${field} is too long`);
  return value.trim();
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly storageService: StorageService,
  ) {}

  async createDraft(session: WalletSession, body: { bountyId?: unknown; title?: unknown; description?: unknown; poc?: unknown; attachments?: unknown }) {
    const bountyId = typeof body.bountyId === "string" && /^[0-9]+$/.test(body.bountyId) ? body.bountyId : null;
    if (!bountyId) throw new BadRequestException("Choose a bounty");
    const title = cleanText(body.title, "Title", 200);
    const description = cleanText(body.description, "Impact", 20000);
    const poc = cleanText(body.poc, "Reproduction steps", 50000);
    const attachments = this.validateAttachments(body.attachments);

    const bounty = await this.db.query<{ company: string; accepting: boolean; stake: string }>(
      `select company, (escrow - reserved >= reward + dispute_fee) as accepting,
              div((reward + dispute_fee) * stake_bps, 10000)::text as stake
       from bounties where bounty_id = $1`,
      [bountyId],
    );
    const target = bounty.rows[0];
    if (!target) throw new NotFoundException("Unknown bounty");
    if (target.company === session.address) throw new ForbiddenException("A company cannot report on its own bounty");
    if (!target.accepting) throw new BadRequestException("This bounty has no free escrow for another report");

    const contentHash = buildReportHash(title, description, poc, attachments);
    const commitment = reportCommitment(requireChainConfig(), BigInt(bountyId), session.address, contentHash).toLowerCase();

    const existing = await this.db.query<{ report_id: string | null }>(
      "select r.report_id::text as report_id from report_contents rc left join reports r on r.commitment = rc.commitment where rc.commitment = $1",
      [commitment],
    );
    if (existing.rows[0]?.report_id) {
      throw new BadRequestException("This report was already submitted");
    }
    if (!existing.rows[0]) {
      const saved = await this.storageService.persistAttachments(commitment, attachments);
      await this.db.transaction(async (tx) => {
        await tx.query(
          `insert into report_contents (commitment, bounty_id, author, title, description, poc, content_hash)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [commitment, bountyId, session.address, title, description, poc, contentHash],
        );
        for (const file of saved) {
          await tx.query(
            "insert into report_files (commitment, file_name, mime_type, sha256, storage_path) values ($1, $2, $3, $4, $5)",
            [commitment, file.fileName, file.mimeType, file.sha256, file.storagePath],
          );
        }
      });
    }

    // The contract derives the commitment from msg.sender, so only the content hash is sent.
    return { commitment, intent: registryIntent("submitReport", [bountyId, contentHash], target.stake) };
  }

  async submitIntent(session: WalletSession, commitment: string) {
    const report = await this.load(commitment);
    if (report.author !== session.address) throw new ForbiddenException("Only the author can submit this report");
    if (report.report_id) throw new BadRequestException("This report is already on-chain");
    return { intent: registryIntent("submitReport", [report.bounty_id, report.content_hash], report.stake) };
  }

  async listMine(author: string) {
    const result = await this.db.query(`${REPORT_SELECT} where rc.author = $1 order by rc.created_at desc limit 100`, [author]);
    return result.rows;
  }

  async getForViewer(session: WalletSession, commitment: string) {
    const report = await this.load(commitment);
    await this.assertCanView(session, report);
    const files = await this.db.query(
      "select id::text as id, file_name, mime_type, sha256 from report_files where commitment = $1 order by id asc",
      [report.commitment],
    );
    const reason = report.report_id
      ? await this.db.query("select body, created_at from reject_reasons where report_id = $1 order by created_at desc limit 1", [report.report_id])
      : { rows: [] };
    const disputes = report.report_id
      ? await this.db.query(
          `select d.dispute_id::text as dispute_id, d.ruling, d.upheld, d.dismissed, d.quorum, d.eligible, d.deadline, e.body as evidence
           from disputes d left join dispute_evidence e on e.evidence_hash = d.evidence_hash
           where d.report_id = $1 order by d.dispute_id asc`,
          [report.report_id],
        )
      : { rows: [] };
    return { ...report, files: files.rows, rejectReason: reason.rows[0] ?? null, disputes: disputes.rows };
  }

  async getFileForViewer(session: WalletSession, commitment: string, fileId: string) {
    const report = await this.load(commitment);
    await this.assertCanView(session, report);
    if (!/^[0-9]+$/.test(fileId)) throw new NotFoundException("File not found");
    const result = await this.db.query<{ file_name: string; mime_type: string; storage_path: string }>(
      "select file_name, mime_type, storage_path from report_files where id = $1 and commitment = $2",
      [fileId, report.commitment],
    );
    if (!result.rows[0]) throw new NotFoundException("File not found");
    return result.rows[0];
  }

  async acceptIntent(session: WalletSession, commitment: string) {
    const report = await this.load(commitment);
    this.assertCompany(session, report);
    if (report.status !== "PENDING" && report.status !== "REJECTED") throw new BadRequestException("Only pending or rejected reports can be accepted");
    return { intent: registryIntent("acceptReport", [report.report_id!]) };
  }

  async rejectIntent(session: WalletSession, commitment: string, reason: unknown) {
    const report = await this.load(commitment);
    this.assertCompany(session, report);
    if (report.status !== "PENDING") throw new BadRequestException("Only pending reports can be rejected");
    const body = cleanText(reason, "Reason", 5000);
    const reasonHash = hashText({ reportId: report.report_id, body, salt: randomBytes(16).toString("hex") });
    await this.db.query("insert into reject_reasons (reason_hash, report_id, body) values ($1, $2, $3)", [reasonHash, report.report_id, body]);
    return { intent: registryIntent("rejectReport", [report.report_id!, reasonHash]) };
  }

  async disputeIntent(session: WalletSession, commitment: string, evidence: unknown) {
    const report = await this.load(commitment);
    if (report.author !== session.address) throw new ForbiddenException("Only the author can dispute this report");
    const unanswered = report.status === "PENDING" && report.response_deadline !== null
      && new Date(report.response_deadline).getTime() < Date.now();
    if (report.status !== "REJECTED" && !unanswered) {
      throw new BadRequestException("Only rejected reports, or pending ones past the company's response deadline, can be disputed");
    }
    if ((report.rounds ?? 0) >= MAX_ROUNDS) throw new BadRequestException("No dispute rounds left for this report");
    const body = cleanText(evidence, "Argument", 10000);
    const evidenceHash = hashText({ reportId: report.report_id, body, salt: randomBytes(16).toString("hex") });
    await this.db.query(
      "insert into dispute_evidence (evidence_hash, report_id, author, body) values ($1, $2, $3, $4)",
      [evidenceHash, report.report_id, session.address, body],
    );
    return { intent: registryIntent("openDispute", [report.report_id!, evidenceHash], report.dispute_fee) };
  }

  async finalizeIntent(commitment: string) {
    const report = await this.load(commitment);
    if (report.status !== "REJECTED") throw new BadRequestException("Only rejected reports can be finalized");
    if (report.dispute_deadline && new Date(report.dispute_deadline).getTime() > Date.now()) {
      throw new BadRequestException("The dispute window is still open");
    }
    return { intent: registryIntent("finalizeRejection", [report.report_id!]) };
  }

  private async load(commitment: string) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(commitment)) throw new NotFoundException("Report not found");
    const result = await this.db.query<ReportRow>(`${REPORT_SELECT} where rc.commitment = $1`, [commitment.toLowerCase()]);
    if (!result.rows[0]) throw new NotFoundException("Report not found");
    return result.rows[0];
  }

  private assertCompany(session: WalletSession, report: ReportRow) {
    if (report.company !== session.address) throw new ForbiddenException("Only the bounty's company can do this");
    if (!report.report_id) throw new BadRequestException("This report is not on-chain yet");
  }

  private async assertCanView(session: WalletSession, report: ReportRow) {
    const actor = session.address;
    if (report.author === actor || (report.company === actor && report.report_id)) {
      return;
    }
    if (report.report_id) {
      const assigned = await this.db.query(
        `select 1 from disputes d where d.report_id = $1 and ${eligibleVoter("$2")} limit 1`,
        [report.report_id, actor],
      );
      if (assigned.rows[0]) return;
    }
    throw new ForbiddenException("You don't have permission to view this report");
  }

  private validateAttachments(value: unknown): AttachmentDto[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new BadRequestException("Invalid attachments");
    if (value.length > MAX_ATTACHMENTS_PER_REPORT) {
      throw new BadRequestException(`You can attach up to ${MAX_ATTACHMENTS_PER_REPORT} files per report.`);
    }
    const maxMb = Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024));
    return value.map((raw) => {
      const attachment = raw as Partial<AttachmentDto>;
      if (typeof attachment.fileName !== "string" || typeof attachment.mimeType !== "string" || typeof attachment.contentBase64 !== "string") {
        throw new BadRequestException("Invalid attachment");
      }
      if (!isAllowedAttachmentMime(attachment.mimeType)) {
        throw new BadRequestException(
          `File type not allowed (${attachment.fileName || attachment.mimeType}). Accepted types: ${ALLOWED_ATTACHMENT_MIME.join(", ")}.`,
        );
      }
      if (base64ByteLength(attachment.contentBase64) > MAX_ATTACHMENT_BYTES) {
        throw new BadRequestException(`File "${attachment.fileName}" exceeds the ${maxMb}MB limit.`);
      }
      return attachment as AttachmentDto;
    });
  }
}
