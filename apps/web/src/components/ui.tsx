"use client";

import { useCallback, useEffect, useState } from "react";
import { formatEther } from "viem";

import { api } from "../lib/api";
import { sendIntent } from "../lib/intents";
import type { Intent } from "../lib/intents";
import { walletErrorMessage } from "../lib/wallet";
import { useToast } from "./toast";

const STATUS: Record<string, { label: string; tone: string }> = {
  UNCONFIRMED: { label: "Not on-chain yet", tone: "" },
  PENDING: { label: "Pending", tone: "pill-warn" },
  ACCEPTED: { label: "Accepted", tone: "pill-success" },
  REJECTED: { label: "Rejected", tone: "pill-warn" },
  DISPUTED: { label: "In dispute", tone: "pill-info" },
  REJECTION_FINAL: { label: "Rejected (final)", tone: "" },
  NO_DECISION: { label: "No decision", tone: "" },
  NONE: { label: "Voting", tone: "pill-info" },
  UPHELD: { label: "Upheld", tone: "pill-success" },
  DISMISSED: { label: "Dismissed", tone: "" },
  NO_QUORUM: { label: "No quorum", tone: "" },
};

export function StatusPill({ status }: { status: string }) {
  const entry = STATUS[status] ?? { label: status, tone: "" };
  return <span className={`pill ${entry.tone}`}>{entry.label}</span>;
}

export function eth(wei: string | bigint | null | undefined) {
  if (wei === null || wei === undefined) return "0 ETH";
  const value = formatEther(BigInt(wei));
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.slice(0, 4).replace(/0+$/, "");
  return `${whole}${trimmed ? `.${trimmed}` : ""} ETH`;
}

export function formatDate(value: string | null | undefined) {
  if (!value) return "";
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDuration(seconds: number) {
  if (seconds % 86400 === 0) return `${seconds / 86400} day${seconds === 86400 ? "" : "s"}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

export function isPast(value: string | null | undefined) {
  return Boolean(value && new Date(value).getTime() < Date.now());
}

export function useIntentRunner() {
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);

  const run = useCallback(
    async (key: string, label: string, getIntent: () => Promise<{ intent: Intent }>, success: string) => {
      setPending(key);
      try {
        const { intent } = await getIntent();
        await sendIntent(intent, (hash) => toast.showTx(label, hash));
        toast.showSuccess(success);
        return true;
      } catch (caught) {
        toast.showError(walletErrorMessage(caught, "The operation failed."));
        return false;
      } finally {
        setPending(null);
      }
    },
    [toast],
  );

  return { run, pending };
}

type Credit = { contract: "registry" | "manager"; amount: string; intent: Intent };

export function CreditsPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [credits, setCredits] = useState<Credit[]>([]);
  const [tick, setTick] = useState(0);
  const { run, pending } = useIntentRunner();

  useEffect(() => {
    let cancelled = false;
    api<Credit[]>("/credits/mine")
      .then((rows) => { if (!cancelled) setCredits(rows); })
      .catch(() => { if (!cancelled) setCredits([]); });
    return () => { cancelled = true; };
  }, [refreshKey, tick]);

  if (!credits.length) return null;

  return (
    <div className="list-row" style={{ borderColor: "var(--accent)" }}>
      <div>
        <strong>Ready to withdraw</strong>
        <span style={{ display: "block", marginTop: 2 }}>
          {credits.map((credit) => `${eth(credit.amount)} from the ${credit.contract === "registry" ? "bounty registry" : "dispute manager"}`).join(" · ")}
        </span>
      </div>
      <div className="row-actions">
        {credits.map((credit) => (
          <button
            key={credit.contract}
            type="button"
            disabled={pending !== null}
            onClick={async () => {
              const ok = await run(credit.contract, "Withdrawing…", async () => ({ intent: credit.intent }), "Funds sent to your wallet.");
              if (ok) setTick((value) => value + 1);
            }}
          >
            {pending === credit.contract ? "Withdrawing…" : `Withdraw ${eth(credit.amount)}`}
          </button>
        ))}
      </div>
    </div>
  );
}
