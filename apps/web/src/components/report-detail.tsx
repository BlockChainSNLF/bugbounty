"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { api, apiBlobUrl } from "../lib/api";
import { explorerTxUrl, shortHash } from "../lib/explorer";
import type { Intent } from "../lib/intents";
import { getStoredSession, SESSION_EVENT } from "../lib/session";
import { AddressDisplay } from "./address-display";
import { StatusPill, formatDate, isPast, useIntentRunner } from "./ui";

type ReportFile = { id: string; file_name: string; mime_type: string; sha256: string };

type DisputeSummary = {
  dispute_id: string;
  ruling: string;
  upheld: number;
  dismissed: number;
  quorum: number;
  eligible: number;
  deadline: string;
  evidence: string | null;
};

type ReportDetailData = {
  commitment: string;
  bounty_id: string;
  bounty_title: string;
  author: string;
  author_alias: string | null;
  company: string;
  company_alias: string | null;
  title: string;
  description: string;
  poc: string;
  status: string;
  rounds: number | null;
  report_id: string | null;
  dispute_deadline: string | null;
  response_deadline: string | null;
  tx_hash: string | null;
  dispute_fee: string;
  files: ReportFile[];
  rejectReason: { body: string; created_at: string } | null;
  disputes: DisputeSummary[];
};

const ROLE_HOME: Record<string, string> = { hunter: "/hunter", company: "/company", arbitrator: "/arbitrator" };

export function ReportDetail({ id }: { id: string }) {
  const [report, setReport] = useState<ReportDetailData | null>(null);
  const [session, setSession] = useState<{ address: string; role: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [tick, setTick] = useState(0);
  const { run, pending } = useIntentRunner();
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const stored = getStoredSession();
      setSession(stored ? { address: stored.address, role: stored.role } : null);
      if (!stored) {
        if (!cancelled) { setLoading(false); setError("Connect your wallet to view the evidence."); }
        return;
      }
      try {
        const response = await api<ReportDetailData>(`/reports/${id}`);
        if (!cancelled) { setReport(response); setError(null); }
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "Could not load the report");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    window.addEventListener(SESSION_EVENT, load);
    window.addEventListener("storage", load);
    return () => {
      cancelled = true;
      window.removeEventListener(SESSION_EVENT, load);
      window.removeEventListener("storage", load);
    };
  }, [id, tick]);

  function goBack() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    router.push(session ? ROLE_HOME[session.role] ?? "/" : "/");
  }

  async function openFile(file: ReportFile) {
    try {
      setOpeningId(file.id);
      const url = await apiBlobUrl(`/reports/${id}/files/${file.id}`);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not open the file");
    } finally {
      setOpeningId(null);
    }
  }

  if (loading) {
    return <section className="grid"><div className="empty">Loading report…</div></section>;
  }

  if (!report) {
    return (
      <section className="grid">
        <button className="secondary" style={{ width: "auto", padding: "8px 14px", justifySelf: "start" }} onClick={goBack} type="button">← Back</button>
        <div className="panel">
          <h2>Report</h2>
          <p className="danger">{error ?? "Report not found"}</p>
        </div>
      </section>
    );
  }

  const isCompany = session?.address === report.company;
  const canResolve = isCompany && (report.status === "PENDING" || report.status === "REJECTED");
  const windowClosed = report.status === "REJECTED" && report.dispute_deadline && new Date(report.dispute_deadline).getTime() < Date.now();

  return (
    <section className="grid">
      <button className="secondary" style={{ width: "auto", padding: "8px 14px", justifySelf: "start" }} onClick={goBack} type="button">← Back</button>

      <div className="panel">
        <div className="stack-row">
          <div>
            <p className="eyebrow" style={{ margin: "0 0 4px" }}>{report.bounty_title}</p>
            <h2 style={{ margin: 0 }}>{report.title}</h2>
            <span style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 6, marginTop: 6 }} className="muted">
              by <AddressDisplay address={report.author} alias={report.author_alias} />
            </span>
          </div>
          <div className="row-actions">
            <StatusPill status={report.status} />
            {report.tx_hash ? <a className="tx-link" href={explorerTxUrl(report.tx_hash)} target="_blank" rel="noopener noreferrer">{shortHash(report.tx_hash)} ↗</a> : null}
          </div>
        </div>
        <p style={{ marginTop: 18, maxWidth: "70ch", whiteSpace: "pre-wrap" }}>{report.description}</p>
        <div style={{ marginTop: 14 }}>
          <strong style={{ font: "600 13px var(--font-body)", color: "var(--muted)" }}>Reproduction steps</strong>
          <p style={{ whiteSpace: "pre-wrap", marginTop: 8, padding: "12px 14px", background: "var(--surface2)", borderRadius: 6, font: "400 13px/1.6 var(--font-mono)", overflowWrap: "anywhere" }}>{report.poc}</p>
        </div>
        <div className="dispute-meta" style={{ marginTop: 8 }}>
          <div><strong>Commitment</strong><span className="mono" style={{ fontSize: 12 }}>{shortHash(report.commitment)}</span></div>
          <div><strong>Report id</strong><span>{report.report_id ?? "Not on-chain yet"}</span></div>
          {report.status === "REJECTED" && report.dispute_deadline ? (
            <div><strong>Dispute window</strong><span>until {formatDate(report.dispute_deadline)}</span></div>
          ) : null}
          {report.status === "PENDING" && report.response_deadline ? (
            <div>
              <strong>Company must answer by</strong>
              <span>{formatDate(report.response_deadline)}{isPast(report.response_deadline) ? " · overdue, the hunter can dispute" : ""}</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="panel">
        <h3>Attached evidence</h3>
        {report.files.length ? (
          <div className="grid" style={{ gap: 10, marginTop: 12 }}>
            {report.files.map((file) => (
              <div className="list-row" key={file.id}>
                <div>
                  <strong style={{ overflowWrap: "anywhere" }}>{file.file_name}</strong>
                  <span style={{ display: "block", marginTop: 4 }}>{file.mime_type}</span>
                </div>
                <button style={{ width: "auto", padding: "8px 14px" }} disabled={openingId === file.id} onClick={() => void openFile(file)} type="button">
                  {openingId === file.id ? "Opening…" : "Open"}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 12 }}>This report has no attached files.</p>
        )}
      </div>

      {report.rejectReason ? (
        <div className="panel">
          <h3>Why the company rejected it</h3>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{report.rejectReason.body}</p>
        </div>
      ) : null}

      {report.disputes.length ? (
        <div className="panel">
          <h3>Disputes</h3>
          <div className="grid" style={{ gap: 10, marginTop: 12 }}>
            {report.disputes.map((dispute, index) => (
              <div className="list-row" key={dispute.dispute_id}>
                <div>
                  <strong>Round {index + 1}</strong>
                  {dispute.evidence ? <p className="muted" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", fontSize: 14 }}>{dispute.evidence}</p> : null}
                </div>
                <div className="row-actions">
                  <span>{dispute.upheld} for hunter · {dispute.dismissed} for company · quorum {dispute.quorum}</span>
                  <StatusPill status={dispute.ruling} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {canResolve ? (
        <div className="panel">
          <h3>Decision</h3>
          <p className="muted" style={{ margin: "8px 0 16px", fontSize: 14 }}>
            {report.status === "PENDING"
              ? "Accept to pay the reward, or reject with a reason. The hunter can dispute a rejection."
              : "The report is rejected. You can still accept it while it is not disputed."}
          </p>
          {rejecting ? (
            <div className="grid" style={{ gap: 8 }}>
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why the report is rejected" />
              <div className="row-actions">
                <button type="button" disabled={pending !== null || !reason.trim()} onClick={async () => {
                  const ok = await run("reject", "Rejecting report…", () => api<{ intent: Intent }>(`/reports/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }), "Report rejected.");
                  if (ok) { setRejecting(false); setTick((value) => value + 1); }
                }}>{pending === "reject" ? "Rejecting…" : "Confirm rejection"}</button>
                <button className="secondary" type="button" onClick={() => setRejecting(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="vote-actions">
              <button type="button" disabled={pending !== null} onClick={async () => {
                const ok = await run("accept", "Accepting report…", () => api<{ intent: Intent }>(`/reports/${id}/accept`, { method: "POST" }), "Report accepted. The hunter can withdraw the reward.");
                if (ok) setTick((value) => value + 1);
              }}>{pending === "accept" ? "Accepting…" : "Accept and pay"}</button>
              {report.status === "PENDING" ? <button className="secondary" type="button" onClick={() => setRejecting(true)}>Reject</button> : null}
            </div>
          )}
        </div>
      ) : null}

      {windowClosed ? (
        <div className="panel">
          <h3>Dispute window closed</h3>
          <p className="muted" style={{ margin: "8px 0 16px", fontSize: 14 }}>
            Anyone can make the rejection final now. That releases the reserved escrow and sends the hunter's stake to the platform treasury.
          </p>
          <button style={{ width: "auto" }} type="button" disabled={pending !== null} onClick={async () => {
            const ok = await run("finalize", "Finalizing…", () => api<{ intent: Intent }>(`/reports/${id}/finalize`, { method: "POST" }), "Rejection finalized.");
            if (ok) setTick((value) => value + 1);
          }}>{pending === "finalize" ? "Finalizing…" : "Make the rejection final"}</button>
        </div>
      ) : null}

      {error ? <p className="danger">{error}</p> : null}
    </section>
  );
}
