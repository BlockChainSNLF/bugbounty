"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { parseEther } from "viem";

import { MAX_ATTACHMENTS_PER_REPORT, MAX_ATTACHMENT_BYTES, isAllowedAttachmentMime } from "@bugbounty/shared/attachments";

import { api } from "../lib/api";
import { explorerTxUrl, shortHash } from "../lib/explorer";
import type { Intent } from "../lib/intents";
import { ensureWalletSession, getPreferredWallet } from "../lib/session";
import { AddressDisplay } from "./address-display";
import { CreditsPanel, StatusPill, eth, formatDate, isPast, useIntentRunner } from "./ui";

const ATTACHMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt";

type Bounty = {
  bounty_id: string;
  company: string;
  company_alias: string | null;
  title: string;
  description: string;
  out_of_scope: string;
  reward: string;
  dispute_fee: string;
  stake: string;
  escrow: string;
  reserved: string;
  free_escrow: string;
  accepting_reports: boolean;
  report_count: number;
  created_tx: string;
};

type CompanyReport = {
  report_id: string;
  bounty_id: string;
  hunter: string;
  hunter_alias: string | null;
  commitment: string;
  status: string;
  rounds: number;
  dispute_deadline: string | null;
  response_deadline: string | null;
  tx_hash: string;
  title: string;
};

type CompanyBounty = Bounty & { reports: CompanyReport[] };

type HunterReport = {
  commitment: string;
  bounty_id: string;
  bounty_title: string;
  company: string;
  company_alias: string | null;
  title: string;
  status: string;
  rounds: number | null;
  dispute_deadline: string | null;
  response_deadline: string | null;
  tx_hash: string | null;
  dispute_fee: string;
  stake: string;
};

type Config = { managerParams: { dispute_fee: string } | null; registryParams: { stake_bps: number; dispute_window: number } | null };

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read "${file.name}"`));
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

function validateFiles(files: File[]): string | null {
  if (files.length > MAX_ATTACHMENTS_PER_REPORT) {
    return `You can attach up to ${MAX_ATTACHMENTS_PER_REPORT} files.`;
  }
  const maxMb = Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024));
  for (const file of files) {
    if (file.type && !isAllowedAttachmentMime(file.type)) {
      return `File type not allowed (${file.name}). We accept PDFs, images, and text.`;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return `"${file.name}" exceeds the ${maxMb}MB limit per file.`;
    }
  }
  return null;
}

const RESPONSE_UNITS = { minutes: 60, hours: 3600, days: 86400 } as const;
type ResponseUnit = keyof typeof RESPONSE_UNITS;
const MIN_RESPONSE_SECONDS = 60;
const MAX_RESPONSE_SECONDS = 30 * 86400;

function parseEthInput(value: string) {
  try {
    const wei = parseEther(value.trim());
    return wei > 0n ? wei : null;
  } catch {
    return null;
  }
}

function useConfig() {
  const [config, setConfig] = useState<Config | null>(null);
  useEffect(() => {
    void api<Config>("/config").then(setConfig).catch(() => setConfig(null));
  }, []);
  return config;
}

export function RegisterBountyForm({ onCreated }: { onCreated(): void }) {
  const [payload, setPayload] = useState({ title: "", description: "", outOfScope: "", rewardEth: "" });
  const [response, setResponse] = useState<{ amount: string; unit: ResponseUnit }>({ amount: "7", unit: "days" });
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useIntentRunner();
  const config = useConfig();
  const fee = config?.managerParams?.dispute_fee ?? null;
  const reward = parseEthInput(payload.rewardEth);
  const responseSeconds = Math.round(Number(response.amount) * RESPONSE_UNITS[response.unit]);

  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      setError(null);
      if (!reward) {
        setError("Enter a reward greater than zero.");
        return;
      }
      if (!Number.isFinite(responseSeconds) || responseSeconds < MIN_RESPONSE_SECONDS || responseSeconds > MAX_RESPONSE_SECONDS) {
        setError("The response deadline must be between 1 minute and 30 days.");
        return;
      }
      const ok = await run("create", "Publishing bounty…", async () => {
        await ensureWalletSession(["company"]);
        return api<{ intent: Intent }>("/bounties/drafts", {
          method: "POST",
          body: JSON.stringify({ title: payload.title, description: payload.description, outOfScope: payload.outOfScope, rewardWei: reward.toString(), responseWindowSeconds: responseSeconds }),
        });
      }, "Bounty published.");
      if (ok) {
        setPayload({ title: "", description: "", outOfScope: "", rewardEth: "" });
        setResponse({ amount: "7", unit: "days" });
        onCreated();
      }
    }}>
      <div className="form-header">
        <span className="surface-kicker">New bounty</span>
        <h3>Publish a bounty</h3>
      </div>
      <label>
        <span>Bounty name</span>
        <input value={payload.title} onChange={(event) => setPayload({ ...payload, title: event.target.value })} placeholder="Customer portal" />
      </label>
      <label>
        <span>In scope</span>
        <textarea value={payload.description} onChange={(event) => setPayload({ ...payload, description: event.target.value })} placeholder="Domains, contracts, and systems you accept for testing" />
      </label>
      <label>
        <span>Out of scope <span className="muted" style={{ fontWeight: 400 }}>· what you don't accept</span></span>
        <textarea value={payload.outOfScope} onChange={(event) => setPayload({ ...payload, outOfScope: event.target.value })} placeholder="Phishing, DoS, scanner findings without PoC, staging environments…" />
      </label>
      <label>
        <span>Reward per valid report, in ETH</span>
        <input inputMode="decimal" value={payload.rewardEth} onChange={(event) => setPayload({ ...payload, rewardEth: event.target.value })} placeholder="0.5" />
      </label>
      <label>
        <span>Response deadline <span className="muted" style={{ fontWeight: 400 }}>· how long you have to accept or reject each report</span></span>
        <div className="row-actions">
          <input inputMode="decimal" value={response.amount} onChange={(event) => setResponse({ ...response, amount: event.target.value })} style={{ width: 110 }} />
          <select value={response.unit} onChange={(event) => setResponse({ ...response, unit: event.target.value as ResponseUnit })} style={{ width: "auto" }}>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </select>
        </div>
      </label>
      <p className="muted" style={{ margin: 0, fontSize: 14 }}>
        If you don&apos;t answer a report in time, the hunter can take it straight to the arbitrators.
      </p>
      {reward && fee ? (
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          You lock {eth(reward + BigInt(fee))}: the reward plus the {eth(fee)} dispute fee that covers one report. Add more escrow later to pay more reports.
        </p>
      ) : null}
      <button disabled={pending !== null} type="submit">{pending ? "Publishing…" : "Publish bounty"}</button>
      {error ? <p className="danger">{error}</p> : null}
    </form>
  );
}

function RejectControl({ report, onDone }: { report: CompanyReport; onDone(): void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { run, pending } = useIntentRunner();
  if (!open) {
    return <button className="secondary" type="button" onClick={() => setOpen(true)}>Reject</button>;
  }
  return (
    <div className="grid" style={{ gap: 8, width: "100%" }}>
      <textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why the report is rejected. The hunter and, if disputed, the arbitrators will read this." style={{ minHeight: 72 }} />
      <div className="row-actions">
        <button type="button" disabled={pending !== null || !reason.trim()} onClick={async () => {
          const ok = await run("reject", "Rejecting report…", () => api<{ intent: Intent }>(`/reports/${report.commitment}/reject`, {
            method: "POST",
            body: JSON.stringify({ reason }),
          }), "Report rejected.");
          if (ok) { setOpen(false); onDone(); }
        }}>{pending ? "Rejecting…" : "Confirm rejection"}</button>
        <button className="secondary" type="button" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

function EscrowControls({ bounty, onDone }: { bounty: Bounty; onDone(): void }) {
  const [amount, setAmount] = useState("");
  const { run, pending } = useIntentRunner();
  const wei = parseEthInput(amount);
  return (
    <div className="stack-row" style={{ alignItems: "center", marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
      <p className="muted" style={{ margin: 0, fontSize: 13, maxWidth: "48ch" }}>
        {eth(bounty.free_escrow)} free · {eth(bounty.reserved)} reserved for open reports. Each report reserves {eth(BigInt(bounty.reward) + BigInt(bounty.dispute_fee))}.
      </p>
      <div className="row-actions">
        <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="ETH" style={{ width: 110 }} />
        <button type="button" disabled={!wei || pending !== null} onClick={async () => {
          const ok = await run("fund", "Adding escrow…", () => api<{ intent: Intent }>(`/bounties/${bounty.bounty_id}/fund`, {
            method: "POST",
            body: JSON.stringify({ amountWei: wei!.toString() }),
          }), "Escrow added.");
          if (ok) { setAmount(""); onDone(); }
        }}>Add</button>
        <button className="secondary" type="button" disabled={!wei || pending !== null || BigInt(bounty.free_escrow) === 0n} onClick={async () => {
          const ok = await run("withdraw", "Withdrawing escrow…", () => api<{ intent: Intent }>(`/bounties/${bounty.bounty_id}/withdraw`, {
            method: "POST",
            body: JSON.stringify({ amountWei: wei!.toString() }),
          }), "Escrow moved to your withdrawable balance.");
          if (ok) { setAmount(""); onDone(); }
        }}>Take out</button>
      </div>
    </div>
  );
}

export function CompanyBountiesPanel({ refreshKey }: { refreshKey: number }) {
  const [bounties, setBounties] = useState<CompanyBounty[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const { run, pending } = useIntentRunner();
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    let mounted = true;
    api<CompanyBounty[]>("/bounties/mine")
      .then((rows) => { if (mounted) { setBounties(rows); setError(null); } })
      .catch((caught) => { if (mounted) setError(caught instanceof Error ? caught.message : "Could not load your bounties"); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [refreshKey, tick]);

  if (loading) return <div className="empty">Loading your bounties…</div>;

  return (
    <div className="grid">
      <CreditsPanel refreshKey={tick} />
      {error ? <p className="danger">{error}</p> : null}
      {!bounties.length && !error ? (
        <div className="empty"><h3>No bounties yet</h3><p>Approved companies publish bounties in the <strong>Create bounty</strong> tab.</p></div>
      ) : null}
      {bounties.map((bounty) => {
        const open = bounty.reports.filter((report) => ["PENDING", "REJECTED", "DISPUTED"].includes(report.status));
        const closed = bounty.reports.filter((report) => !["PENDING", "REJECTED", "DISPUTED"].includes(report.status));
        return (
          <article className="program-card" key={bounty.bounty_id}>
            <div className="stack-row">
              <div>
                <h3>{bounty.title}</h3>
                <p className="muted" style={{ margin: "6px 0 0", maxWidth: "60ch" }}>{bounty.description}</p>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ font: "400 24px/1.1 var(--font-display)", color: "var(--ink)", whiteSpace: "nowrap" }}>{eth(bounty.reward)}</div>
                <div className="muted" style={{ fontSize: 13 }}>per valid report</div>
              </div>
            </div>

            <div className="dispute-meta" style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
              <div><strong>Escrow</strong><p className="muted" style={{ margin: 0 }}>{eth(bounty.escrow)}</p></div>
              <div><strong>Open reports</strong><p className="muted" style={{ margin: 0 }}>{open.length}</p></div>
              <div><strong>Closed reports</strong><p className="muted" style={{ margin: 0 }}>{closed.length}</p></div>
            </div>

            <div className="grid" style={{ marginTop: 16, gap: 10 }}>
              <strong style={{ font: "600 13px var(--font-body)", color: "var(--muted)" }}>Reports</strong>
              {bounty.reports.length ? bounty.reports.map((report) => (
                <div className="list-row" key={report.report_id}>
                  <div>
                    <Link href={`/reports/${report.commitment}`} style={{ color: "var(--ink)", fontWeight: 600 }}>{report.title}</Link>
                    <span style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 6, marginTop: 4 }}>
                      hunter <AddressDisplay address={report.hunter} alias={report.hunter_alias} link={false} />
                      {report.status === "REJECTED" && report.dispute_deadline ? ` · can dispute until ${formatDate(report.dispute_deadline)}` : ""}
                      {report.status === "PENDING" && report.response_deadline
                        ? isPast(report.response_deadline)
                          ? " · overdue: the hunter can dispute it now"
                          : ` · answer by ${formatDate(report.response_deadline)}`
                        : ""}
                    </span>
                  </div>
                  <div className="row-actions">
                    <StatusPill status={report.status} />
                    <a className="tx-link" href={explorerTxUrl(report.tx_hash)} target="_blank" rel="noopener noreferrer">{shortHash(report.tx_hash)} ↗</a>
                    {report.status === "PENDING" || report.status === "REJECTED" ? (
                      <button type="button" disabled={pending !== null} onClick={async () => {
                        const ok = await run(`accept-${report.report_id}`, "Accepting report…", () => api<{ intent: Intent }>(`/reports/${report.commitment}/accept`, { method: "POST" }), "Report accepted. The hunter can withdraw the reward.");
                        if (ok) reload();
                      }}>{pending === `accept-${report.report_id}` ? "Accepting…" : "Accept"}</button>
                    ) : null}
                    {report.status === "PENDING" ? <RejectControl report={report} onDone={reload} /> : null}
                  </div>
                </div>
              )) : <p className="muted" style={{ margin: 0 }}>No reports yet.</p>}
            </div>

            <EscrowControls bounty={bounty} onDone={reload} />
          </article>
        );
      })}
    </div>
  );
}

export function ProgramsList({ onReport }: { onReport(bountyId: string): void }) {
  const [bounties, setBounties] = useState<Bounty[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    api<Bounty[]>("/bounties")
      .then((rows) => { if (mounted) setBounties(rows); })
      .catch((caught) => { if (mounted) setError(caught instanceof Error ? caught.message : "Could not load bounties"); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  if (loading) return <div className="empty">Loading bounties…</div>;
  if (error) return <p className="danger">{error}</p>;
  if (!bounties.length) {
    return <div className="empty"><h3>No open bounties</h3><p>When a company publishes a bounty, it will appear here.</p></div>;
  }

  return (
    <div className="two-col">
      {bounties.map((bounty) => (
        <article className="program-card" key={bounty.bounty_id}>
          <div className="stack-row">
            <div>
              <h3 style={{ marginBottom: 4 }}>{bounty.title}</h3>
              <AddressDisplay address={bounty.company} alias={bounty.company_alias} />
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ font: "400 24px/1.1 var(--font-display)", color: "var(--ink)", whiteSpace: "nowrap" }}>{eth(bounty.reward)}</div>
              <div className="muted" style={{ fontSize: 13 }}>per valid report</div>
            </div>
          </div>
          <p className="muted" style={{ margin: "14px 0 0", font: "400 14px/1.6 var(--font-body)" }}>{bounty.description}</p>
          {bounty.out_of_scope ? (
            <div style={{ marginTop: 12, padding: "10px 12px", background: "var(--surface2)", borderRadius: 6, font: "400 13px/1.5 var(--font-body)" }}>
              <span style={{ fontWeight: 600, color: "var(--ink)" }}>Out of scope: </span>
              <span className="muted">{bounty.out_of_scope}</span>
            </div>
          ) : null}
          <div className="stack-row" style={{ alignItems: "center", marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
            <span className="muted" style={{ fontSize: 13 }}>Stake to report: {eth(bounty.stake)} · returned if accepted</span>
            <button style={{ width: "auto", padding: "10px 16px" }} onClick={() => onReport(bounty.bounty_id)} type="button">Report finding</button>
          </div>
        </article>
      ))}
    </div>
  );
}

export function CreateReportForm({ onSubmitted, initialBounty }: { onSubmitted(): void; initialBounty?: string | null }) {
  const [payload, setPayload] = useState({ bountyId: initialBounty ?? "", title: "", description: "", poc: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [bounties, setBounties] = useState<Bounty[]>([]);
  const [loadingBounties, setLoadingBounties] = useState(true);
  const [sessionAddress, setSessionAddress] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { run, pending } = useIntentRunner();

  useEffect(() => { setSessionAddress(getPreferredWallet()); }, []);
  useEffect(() => { if (initialBounty) setPayload((current) => ({ ...current, bountyId: initialBounty })); }, [initialBounty]);
  useEffect(() => {
    let mounted = true;
    api<Bounty[]>("/bounties")
      .then((rows) => { if (mounted) setBounties(rows); })
      .finally(() => { if (mounted) setLoadingBounties(false); });
    return () => { mounted = false; };
  }, []);

  const selected = bounties.find((bounty) => bounty.bounty_id === payload.bountyId);
  const isOwnBounty = Boolean(selected && sessionAddress && selected.company === sessionAddress);

  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      setError(null);
      const filesError = validateFiles(files);
      if (filesError) {
        setError(filesError);
        return;
      }
      const ok = await run("report", "Submitting report…", async () => {
        await ensureWalletSession();
        const attachments = await Promise.all(files.map(async (file) => ({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          contentBase64: await readFileAsBase64(file),
        })));
        return api<{ intent: Intent }>("/reports", {
          method: "POST",
          body: JSON.stringify({ bountyId: payload.bountyId, title: payload.title, description: payload.description, poc: payload.poc, attachments }),
        });
      }, "Report submitted and confirmed on-chain.");
      if (ok) {
        setPayload({ bountyId: "", title: "", description: "", poc: "" });
        setFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = "";
        onSubmitted();
      }
    }}>
      <div className="form-header">
        <span className="surface-kicker">New report</span>
        <h3>Report a finding</h3>
      </div>
      <label>
        <span>Bounty</span>
        <select value={payload.bountyId} onChange={(event) => setPayload({ ...payload, bountyId: event.target.value })}>
          <option value="">{loadingBounties ? "Loading bounties…" : "Choose an open bounty"}</option>
          {bounties.map((bounty) => (
            <option key={bounty.bounty_id} value={bounty.bounty_id}>
              {bounty.title} · {eth(bounty.reward)}{bounty.company_alias ? ` · ${bounty.company_alias}` : ""}
            </option>
          ))}
        </select>
      </label>
      {isOwnBounty ? <p className="danger">This bounty belongs to your wallet. The contract blocks self-reporting.</p> : null}
      <label>
        <span>Title</span>
        <input value={payload.title} onChange={(event) => setPayload({ ...payload, title: event.target.value })} placeholder="Unauthorized access to sensitive data" />
      </label>
      <label>
        <span>Impact</span>
        <textarea value={payload.description} onChange={(event) => setPayload({ ...payload, description: event.target.value })} placeholder="What happens and why it matters" />
      </label>
      <label>
        <span>Reproduction steps</span>
        <textarea value={payload.poc} onChange={(event) => setPayload({ ...payload, poc: event.target.value })} placeholder="Steps to reproduce the finding" />
      </label>
      <label>
        <span>Evidence <span className="muted" style={{ fontWeight: 400 }}>· PDF, images or text · up to {Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB each</span></span>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          onChange={(event) => {
            const chosen = Array.from(event.target.files ?? []);
            setError(validateFiles(chosen));
            setFiles(chosen);
          }}
        />
      </label>
      {files.length ? (
        <div className="grid" style={{ gap: 6, margin: "0 0 4px" }}>
          {files.map((file) => (
            <div className="list-row" key={`${file.name}-${file.size}`}>
              <span style={{ overflowWrap: "anywhere" }}>{file.name}</span>
              <span>{(file.size / 1024).toFixed(0)} KB</span>
            </div>
          ))}
        </div>
      ) : null}
      {selected ? (
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Submitting sends a stake of {eth(selected.stake)}. You get it back with the reward if the report is accepted, or if the arbitrators can't reach a decision.
        </p>
      ) : null}
      <button disabled={pending !== null || isOwnBounty || !payload.bountyId} type="submit">{pending ? "Submitting…" : "Submit and confirm on-chain"}</button>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Evidence is stored privately off-chain; only its hash is registered on-chain as proof of authorship.</p>
      {error ? <p className="danger">{error}</p> : null}
    </form>
  );
}

function DisputeControl({ report, onDone }: { report: HunterReport; onDone(): void }) {
  const [open, setOpen] = useState(false);
  const [evidence, setEvidence] = useState("");
  const { run, pending } = useIntentRunner();
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)}>Dispute</button>;
  }
  return (
    <div className="grid" style={{ gap: 8, width: "100%" }}>
      <textarea value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder={report.status === "PENDING" ? "Explain to the arbitrators why the report is valid. The company did not answer in time." : "Explain to the arbitrators why the rejection is wrong."} style={{ minHeight: 72 }} />
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Opening a dispute costs {eth(report.dispute_fee)}. If you win, the company pays it back.</p>
      <div className="row-actions">
        <button type="button" disabled={pending !== null || !evidence.trim()} onClick={async () => {
          const ok = await run("dispute", "Opening dispute…", () => api<{ intent: Intent }>(`/reports/${report.commitment}/dispute`, {
            method: "POST",
            body: JSON.stringify({ evidence }),
          }), "Dispute opened. The arbitrators can now vote.");
          if (ok) { setOpen(false); onDone(); }
        }}>{pending ? "Opening…" : "Open dispute"}</button>
        <button className="secondary" type="button" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

export function HunterReportsPanel({ refreshKey }: { refreshKey: number }) {
  const [reports, setReports] = useState<HunterReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const { run, pending } = useIntentRunner();
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    let mounted = true;
    api<HunterReport[]>("/reports/mine")
      .then((rows) => { if (mounted) { setReports(rows); setError(null); } })
      .catch((caught) => { if (mounted) setError(caught instanceof Error ? caught.message : "Could not load your reports"); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [refreshKey, tick]);

  if (loading) return <div className="empty">Loading your reports…</div>;

  return (
    <div className="grid">
      <CreditsPanel refreshKey={tick} />
      {error ? <p className="danger">{error}</p> : null}
      {reports.length ? reports.map((report) => (
        <div className="list-row" key={report.commitment}>
          <div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Link href={`/reports/${report.commitment}`} style={{ color: "var(--ink)", fontWeight: 600 }}>{report.title}</Link>
              <StatusPill status={report.status} />
            </div>
            <span style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4, alignItems: "baseline" }}>
              {report.bounty_title} · <AddressDisplay address={report.company} alias={report.company_alias} link={false} />
              {report.status === "REJECTED" && report.dispute_deadline ? ` · dispute before ${formatDate(report.dispute_deadline)}` : ""}
              {report.status === "PENDING" && report.response_deadline
                ? isPast(report.response_deadline)
                  ? " · the company missed its deadline, you can dispute"
                  : ` · company answers by ${formatDate(report.response_deadline)}`
                : ""}
            </span>
          </div>
          <div className="row-actions">
            {report.tx_hash ? <a className="tx-link" href={explorerTxUrl(report.tx_hash)} target="_blank" rel="noopener noreferrer">{shortHash(report.tx_hash)} ↗</a> : null}
            {report.status === "UNCONFIRMED" ? (
              <button type="button" disabled={pending !== null} onClick={async () => {
                const ok = await run("submit", "Confirming on-chain…", () => api<{ intent: Intent }>(`/reports/${report.commitment}/submit`, { method: "POST" }), "Report confirmed on-chain.");
                if (ok) reload();
              }}>{pending ? "Confirming…" : "Confirm on-chain"}</button>
            ) : null}
            {(report.status === "REJECTED" && (report.rounds ?? 0) < 2) || (report.status === "PENDING" && isPast(report.response_deadline))
              ? <DisputeControl report={report} onDone={reload} />
              : null}
          </div>
        </div>
      )) : <div className="empty">No reports yet. Choose a bounty in the <strong>Bounties</strong> tab to get started.</div>}
    </div>
  );
}
