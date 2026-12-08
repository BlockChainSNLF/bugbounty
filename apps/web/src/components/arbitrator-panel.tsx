"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { api } from "../lib/api";
import type { Intent } from "../lib/intents";
import { getStoredSession, SESSION_EVENT } from "../lib/session";
import { AddressDisplay } from "./address-display";
import { CreditsPanel, StatusPill, eth, formatDate, useIntentRunner } from "./ui";

type Vote = { arbitrator: string; alias: string | null; upheld: boolean };

type Dispute = {
  dispute_id: string;
  hunter: string;
  hunter_alias: string | null;
  company: string;
  company_alias: string | null;
  eligible: number;
  quorum: number;
  deadline: string;
  upheld: number;
  dismissed: number;
  ruling: string;
  pot: string;
  evidence: string | null;
  commitment: string | null;
  report_title: string;
  report_description: string | null;
  bounty_title: string;
  can_vote: boolean;
  my_vote: boolean | null;
  my_fee_claimed: boolean | null;
  votes: Vote[];
};

export function ArbitratorPanel() {
  const [session, setSession] = useState<{ address: string; role: string } | null>(null);
  const [disputes, setDisputes] = useState<Dispute[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const { run, pending } = useIntentRunner();
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const stored = getStoredSession();
      if (!stored) {
        if (!cancelled) { setSession(null); setLoading(false); }
        return;
      }
      try {
        const [me, rows] = await Promise.all([
          api<{ address: string; role: string }>("/me"),
          api<Dispute[]>("/disputes"),
        ]);
        if (!cancelled) { setSession(me); setDisputes(rows); setError(null); }
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "Could not load your disputes");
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
  }, [tick]);

  if (loading) {
    return <div className="panel"><p className="muted" style={{ margin: 0 }}>Loading disputes…</p></div>;
  }

  if (!session) {
    return (
      <div className="panel">
        <h2>Arbitrator panel</h2>
        <p className="muted">Connect an arbitrator wallet to see the disputes you can vote on.</p>
        {error ? <p className="danger">{error}</p> : null}
      </div>
    );
  }

  return (
    <section className="grid">
      <CreditsPanel refreshKey={tick} />
      {error ? <p className="danger">{error}</p> : null}
      {!disputes.length ? (
        <div className="empty">
          <h3>No disputes for you</h3>
          <p>Disputes opened while you are an arbitrator appear here. You vote on every dispute you are eligible for.</p>
        </div>
      ) : null}
      {disputes.map((dispute) => {
        const open = dispute.ruling === "NONE";
        const deadlinePassed = new Date(dispute.deadline).getTime() < Date.now();
        const decided = dispute.upheld >= dispute.quorum || dispute.dismissed >= dispute.quorum;
        const canVote = open && dispute.can_vote && dispute.my_vote === null && !deadlinePassed;
        const canResolve = open && (decided || deadlinePassed);
        const canClaim = (dispute.ruling === "UPHELD" || dispute.ruling === "DISMISSED") && dispute.my_vote !== null && !dispute.my_fee_claimed;
        return (
          <article className="panel grid" key={dispute.dispute_id}>
            <div className="stack-row">
              <div>
                <p className="eyebrow" style={{ margin: "0 0 4px" }}>{dispute.bounty_title} · dispute #{dispute.dispute_id}</p>
                <h3 style={{ margin: 0 }}>{dispute.report_title}</h3>
                <span className="muted" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6, alignItems: "baseline" }}>
                  hunter <AddressDisplay address={dispute.hunter} alias={dispute.hunter_alias} link={false} />
                  · company <AddressDisplay address={dispute.company} alias={dispute.company_alias} link={false} />
                </span>
              </div>
              <div className="row-actions">
                {dispute.commitment ? <Link className="tx-link" href={`/reports/${dispute.commitment}`}>Read the report</Link> : null}
                <StatusPill status={dispute.ruling} />
              </div>
            </div>

            {dispute.report_description ? <p style={{ margin: 0, maxWidth: "70ch" }}>{dispute.report_description}</p> : null}
            {dispute.evidence ? (
              <div style={{ padding: "12px 14px", background: "var(--surface2)", borderRadius: 6 }}>
                <strong style={{ font: "600 13px var(--font-body)", color: "var(--muted)" }}>Hunter's argument</strong>
                <p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{dispute.evidence}</p>
              </div>
            ) : null}

            <div className="dispute-meta">
              <div><strong>For the hunter</strong><span>{dispute.upheld} of {dispute.quorum} needed</span></div>
              <div><strong>For the company</strong><span>{dispute.dismissed} of {dispute.quorum} needed</span></div>
              <div><strong>{open ? "Voting closes" : "Voting closed"}</strong><span>{formatDate(dispute.deadline)}</span></div>
              <div><strong>Fee pot</strong><span>{eth(dispute.pot)} split among voters</span></div>
            </div>

            {dispute.my_vote !== null ? (
              <p className="muted" style={{ margin: 0 }}>You voted {dispute.my_vote ? "for the hunter" : "for the company"}.</p>
            ) : null}

            <div className="vote-actions">
              {canVote ? (
                <>
                  <button type="button" disabled={pending !== null} onClick={async () => {
                    const ok = await run(`up-${dispute.dispute_id}`, "Registering vote…", () => api<{ intent: Intent }>(`/disputes/${dispute.dispute_id}/vote`, { method: "POST", body: JSON.stringify({ upheld: true }) }), "Vote registered.");
                    if (ok) reload();
                  }}>{pending === `up-${dispute.dispute_id}` ? "Voting…" : "Side with the hunter"}</button>
                  <button className="secondary" type="button" disabled={pending !== null} onClick={async () => {
                    const ok = await run(`down-${dispute.dispute_id}`, "Registering vote…", () => api<{ intent: Intent }>(`/disputes/${dispute.dispute_id}/vote`, { method: "POST", body: JSON.stringify({ upheld: false }) }), "Vote registered.");
                    if (ok) reload();
                  }}>{pending === `down-${dispute.dispute_id}` ? "Voting…" : "Side with the company"}</button>
                </>
              ) : null}
              {canResolve ? (
                <button type="button" disabled={pending !== null} onClick={async () => {
                  const ok = await run(`resolve-${dispute.dispute_id}`, "Resolving dispute…", () => api<{ intent: Intent }>(`/disputes/${dispute.dispute_id}/resolve`, { method: "POST" }), "Dispute resolved.");
                  if (ok) reload();
                }}>{pending === `resolve-${dispute.dispute_id}` ? "Resolving…" : "Resolve dispute"}</button>
              ) : null}
              {canClaim ? (
                <button type="button" disabled={pending !== null} onClick={async () => {
                  const ok = await run(`claim-${dispute.dispute_id}`, "Claiming fee…", () => api<{ intent: Intent }>(`/disputes/${dispute.dispute_id}/claim`, { method: "POST" }), "Fee added to your withdrawable balance.");
                  if (ok) reload();
                }}>{pending === `claim-${dispute.dispute_id}` ? "Claiming…" : "Claim your share of the fee"}</button>
              ) : null}
            </div>
          </article>
        );
      })}
    </section>
  );
}
