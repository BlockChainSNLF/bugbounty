"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { api } from "../lib/api";
import { explorerTxUrl, shortHash } from "../lib/explorer";
import { AddressDisplay } from "./address-display";
import { eth, formatDuration } from "./ui";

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
  free_escrow: string;
  accepting_reports: boolean;
  report_count: number;
  dispute_window: number;
  response_window: number;
  created_tx: string;
};

export function BountyDetail({ id }: { id: string }) {
  const [bounty, setBounty] = useState<Bounty | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Bounty>(`/bounties/${id}`).then(setBounty).catch((caught) => setError(caught instanceof Error ? caught.message : "Bounty not found"));
  }, [id]);

  if (error) return <div className="panel"><h2>Bounty</h2><p className="danger">{error}</p></div>;
  if (!bounty) return <div className="empty">Loading bounty…</div>;

  return (
    <section className="grid">
      <div className="panel">
        <div className="stack-row">
          <div>
            <p className="eyebrow" style={{ margin: "0 0 4px" }}>Bounty #{bounty.bounty_id}</p>
            <h1>{bounty.title}</h1>
            <span className="muted" style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "baseline" }}>
              by <AddressDisplay address={bounty.company} alias={bounty.company_alias} />
            </span>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ font: "400 32px/1.1 var(--font-display)", whiteSpace: "nowrap" }}>{eth(bounty.reward)}</div>
            <div className="muted" style={{ fontSize: 13 }}>per valid report</div>
          </div>
        </div>
        <p style={{ marginTop: 18, maxWidth: "70ch", whiteSpace: "pre-wrap" }}>{bounty.description}</p>
        {bounty.out_of_scope ? (
          <p className="muted" style={{ maxWidth: "70ch", whiteSpace: "pre-wrap" }}><strong style={{ color: "var(--ink)" }}>Out of scope: </strong>{bounty.out_of_scope}</p>
        ) : null}
        <div className="dispute-meta" style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
          <div><strong>Free escrow</strong><span>{eth(bounty.free_escrow)}</span></div>
          <div><strong>Stake to report</strong><span>{eth(bounty.stake)}</span></div>
          <div><strong>Dispute fee</strong><span>{eth(bounty.dispute_fee)}</span></div>
          <div><strong>Company answers within</strong><span>{formatDuration(bounty.response_window)}</span></div>
          <div><strong>Reports so far</strong><span>{bounty.report_count}</span></div>
          <div><strong>Created in</strong><a className="tx-link" href={explorerTxUrl(bounty.created_tx)} target="_blank" rel="noopener noreferrer">{shortHash(bounty.created_tx)} ↗</a></div>
        </div>
        {bounty.accepting_reports ? (
          <div style={{ marginTop: 18 }}>
            <Link className="button-link" style={{ width: "auto", display: "inline-flex" }} href="/hunter">Report a finding</Link>
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 18 }}>This bounty has no free escrow for new reports right now.</p>
        )}
      </div>
    </section>
  );
}
