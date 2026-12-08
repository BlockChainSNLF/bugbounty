"use client";

import { useEffect, useState } from "react";
import { formatEther } from "viem";

import { api } from "../lib/api";
import { connectPreferredWallet, getActiveWalletAccount, getWalletAccounts, requestWalletAccounts, signMessage } from "../lib/wallet";
import { sendIntent } from "../lib/intents";
import type { Intent } from "../lib/intents";

type Session = {
  address: string;
  role: string;
};

type Overview = {
  companies: Array<{ address: string; approved: boolean; alias: string | null }>;
  arbitrators: Array<{ address: string; active: boolean; since_seq: string; alias: string | null }>;
  bounties: Array<{ bounty_id: string; title: string; reward: string; escrow: string; company: string; report_count: number }>;
  disputes: Array<{ dispute_id: string; ruling: string; upheld: number; dismissed: number; quorum: number; bounty_title: string; hunter: string }>;
};

type IndexerStatus = { lastBlock: number | null; head: number | null; status: string; error: string | null };

function AdminLogin({ onSession }: { onSession(session: Session): void }) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [selectedAddress, setSelectedAddress] = useState("");

  useEffect(() => {
    if (typeof window === "undefined" || !window.ethereum) {
      return;
    }

    const syncWalletState = (walletAccounts: string[]) => {
      setAccounts(walletAccounts);
      const activeAddress = window.ethereum?.selectedAddress?.toLowerCase();
      setSelectedAddress(activeAddress ?? walletAccounts[0] ?? "");
    };

    void getWalletAccounts().then(syncWalletState).catch(() => undefined);

    const handleAccountsChanged = (nextAccounts: unknown) => {
      syncWalletState((nextAccounts as string[]).map((entry) => entry.toLowerCase()));
    };

    window.ethereum.on?.("accountsChanged", handleAccountsChanged);

    return () => {
      window.ethereum?.removeListener?.("accountsChanged", handleAccountsChanged);
    };
  }, []);

  async function login() {
    try {
      setLoading(true);
      setError(null);
      const walletAccounts = accounts.length > 0 ? accounts : await requestWalletAccounts();
      setAccounts(walletAccounts);
      const activeAddress = await getActiveWalletAccount();
      const address = await connectPreferredWallet(selectedAddress || activeAddress || walletAccounts[0]);
      const nonce = await api<{ message: string }>("/auth/wallet/nonce", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      const signature = await signMessage(address, nonce.message);
      const verified = await api<{ token: string; address: string; role: string; isAdmin: boolean }>("/auth/wallet/verify", {
        method: "POST",
        body: JSON.stringify({ address, signature }),
      });
      if (!verified.isAdmin) {
        throw new Error("This account doesn't have admin permissions.");
      }
      window.localStorage.setItem("bugbounty.admin.token", verified.token);
      window.localStorage.setItem("bugbounty.admin.address", verified.address);
      onSession({ address: verified.address, role: verified.role });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not sign in");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="login-screen">
      <div className="login-panel">
        <span className="eyebrow">BugBounty Grid</span>
        <h1>Admin console</h1>
        {accounts.length > 1 ? (
          <label>
            <span>Active wallet</span>
            <select value={selectedAddress} onChange={(event) => setSelectedAddress(event.target.value)}>
              {accounts.map((address) => (
                <option key={address} value={address}>{address}</option>
              ))}
            </select>
          </label>
        ) : null}
        {accounts.length > 1 ? (
          <p className="muted">The console signs with the active MetaMask account. To use a different one, switch it in the extension before logging in.</p>
        ) : null}
        <button disabled={loading} onClick={login}>{loading ? "Validating…" : "Sign in with admin wallet"}</button>
        {error ? <p className="danger">{error}</p> : null}
      </div>
    </section>
  );
}

function AddressForm({
  eyebrow,
  title,
  action,
  pendingLabel,
  getIntent,
  onDone,
}: {
  eyebrow: string;
  title: string;
  action: string;
  pendingLabel: string;
  getIntent(address: string): Promise<{ intent: Intent }>;
  onDone(): void;
}) {
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  return (
    <form className="panel critical" onSubmit={async (event) => {
      event.preventDefault();
      const account = window.localStorage.getItem("bugbounty.admin.address");
      if (!account) {
        setError("No active admin session.");
        return;
      }
      try {
        setSubmitting(true);
        setError(null);
        setResult(null);
        const { intent } = await getIntent(address.trim());
        await sendIntent(intent, account);
        setResult("Done. The change is on-chain.");
        setAddress("");
        onDone();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message.split("\n")[0] : "The transaction failed");
      } finally {
        setSubmitting(false);
      }
    }}>
      <div className="form-header">
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      <label>
        <span>Wallet</span>
        <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="0x..." />
      </label>
      <button disabled={submitting || !address.trim()} type="submit">{submitting ? pendingLabel : action}</button>
      {result ? <p style={{ color: "var(--success)" }}>{result}</p> : null}
      {error ? <p className="danger">{error}</p> : null}
    </form>
  );
}

function IndexerPanel() {
  const [status, setStatus] = useState<IndexerStatus | null>(null);
  useEffect(() => {
    let mounted = true;
    const load = () => api<IndexerStatus>("/indexer/status").then((value) => { if (mounted) setStatus(value); }).catch(() => undefined);
    void load();
    const timer = setInterval(load, 10000);
    return () => { mounted = false; clearInterval(timer); };
  }, []);
  return (
    <div className="panel">
      <div className="form-header">
        <span className="eyebrow">Indexer</span>
        <h2>Chain sync</h2>
      </div>
      {status ? (
        <>
          <p>Status: <strong>{status.status}</strong></p>
          <p className="muted">Indexed up to block {status.lastBlock ?? "none"}{status.head !== null ? ` of ${status.head}` : ""}.</p>
          {status.error ? <p className="danger">{status.error}</p> : null}
        </>
      ) : <p className="muted">Loading…</p>}
    </div>
  );
}

function trimAddress(address: string) {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function DataPanel({ title, eyebrow, children }: { title: string; eyebrow: string; children: React.ReactNode }) {
  return (
    <div className="panel data-panel">
      <div className="form-header">
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      {children}
    </div>
  );
}

function clearAdminSession() {
  window.localStorage.removeItem("bugbounty.admin.token");
  window.localStorage.removeItem("bugbounty.admin.address");
}

export default function AdminPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);

  async function loadOverview() {
    const response = await api<Overview>("/admin/overview");
    setOverview(response);
    setOverviewError(null);
  }

  useEffect(() => {
    const token = window.localStorage.getItem("bugbounty.admin.token");
    const address = window.localStorage.getItem("bugbounty.admin.address");
    if (token && address) {
      setSession({ address, role: "admin" });
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    void loadOverview().catch((caught) => {
      const message = caught instanceof Error ? caught.message : "";
      if (/session|role|authorization/i.test(message)) {
        clearAdminSession();
        setSession(null);
      }
      setOverviewError(message || "Could not load overview");
    });
  }, [session]);

  async function remove(kind: "companies" | "arbitrators", address: string) {
    const account = window.localStorage.getItem("bugbounty.admin.address");
    if (!account) return;
    try {
      setPendingRemoval(address);
      setOverviewError(null);
      const { intent } = await api<{ intent: Intent }>(`/admin/${kind}/${address}`, { method: "DELETE" });
      await sendIntent(intent, account);
      await loadOverview();
    } catch (caught) {
      setOverviewError(caught instanceof Error ? caught.message.split("\n")[0] : "The transaction failed");
    } finally {
      setPendingRemoval(null);
    }
  }

  if (!session) {
    return <AdminLogin onSession={setSession} />;
  }

  const refresh = () => void loadOverview().catch(() => undefined);

  return (
    <main>
      <header className="topbar">
        <div>
          <span className="eyebrow">Registry owner</span>
          <h1>Control room</h1>
        </div>
        <div className="session-cluster">
          <div className="session-pill">{session.address}</div>
          <button
            className="session-exit"
            onClick={() => {
              void api("/auth/logout", { method: "POST" }).catch(() => undefined).finally(clearAdminSession);
              setOverview(null);
              setOverviewError(null);
              setSession(null);
            }}
            type="button"
          >
            Sign out
          </button>
        </div>
      </header>
      {overviewError ? <p className="danger" style={{ marginBottom: 16 }}>{overviewError}</p> : null}
      <section className="ops-grid">
        <AddressForm
          eyebrow="Bounty registry"
          title="Approve company"
          action="Approve"
          pendingLabel="Approving…"
          getIntent={(address) => api(`/admin/companies/${address}/approve`, { method: "POST" })}
          onDone={refresh}
        />
        <AddressForm
          eyebrow="Dispute manager"
          title="Add arbitrator"
          action="Add"
          pendingLabel="Adding…"
          getIntent={(address) => api("/admin/arbitrators", { method: "POST", body: JSON.stringify({ address }) })}
          onDone={refresh}
        />
        <IndexerPanel />
      </section>
      <section className="dashboard-grid">
        <DataPanel title="Companies" eyebrow="Approved on-chain">
          <div className="list-grid">
            {overview?.companies.length ? overview.companies.map((company) => (
              <div className="list-row" key={company.address}>
                <div>
                  <strong>{company.alias ?? trimAddress(company.address)}</strong>
                  <span>{company.approved ? "Approved" : "Revoked"}</span>
                </div>
                {company.approved ? (
                  <button className="secondary" disabled={pendingRemoval === company.address} onClick={() => void remove("companies", company.address)} type="button">
                    {pendingRemoval === company.address ? "Revoking…" : "Revoke"}
                  </button>
                ) : null}
              </div>
            )) : <p>No companies yet.</p>}
          </div>
        </DataPanel>
        <DataPanel title="Arbitrators" eyebrow="Dispute manager">
          <div className="list-grid">
            {overview?.arbitrators.length ? overview.arbitrators.map((arbitrator) => (
              <div className="list-row" key={arbitrator.address}>
                <div>
                  <strong>{arbitrator.alias ?? trimAddress(arbitrator.address)}</strong>
                  <span>{arbitrator.active ? `Active since role change #${arbitrator.since_seq}` : "Removed"}</span>
                </div>
                {arbitrator.active ? (
                  <button className="secondary" disabled={pendingRemoval === arbitrator.address} onClick={() => void remove("arbitrators", arbitrator.address)} type="button">
                    {pendingRemoval === arbitrator.address ? "Removing…" : "Remove"}
                  </button>
                ) : null}
              </div>
            )) : <p>No arbitrators yet.</p>}
          </div>
        </DataPanel>
        <DataPanel title="Bounties" eyebrow="Latest">
          <div className="list-grid">
            {overview?.bounties.length ? overview.bounties.map((bounty) => (
              <div className="list-row" key={bounty.bounty_id}>
                <div>
                  <strong>{bounty.title}</strong>
                  <span>{trimAddress(bounty.company)} · {bounty.report_count} reports · {formatEther(BigInt(bounty.escrow))} ETH in escrow</span>
                </div>
                <span>{formatEther(BigInt(bounty.reward))} ETH</span>
              </div>
            )) : <p>No bounties yet.</p>}
          </div>
        </DataPanel>
        <DataPanel title="Disputes" eyebrow="Latest">
          <div className="list-grid">
            {overview?.disputes.length ? overview.disputes.map((dispute) => (
              <div className="list-row" key={dispute.dispute_id}>
                <div>
                  <strong>{dispute.bounty_title}</strong>
                  <span>#{dispute.dispute_id} · {dispute.ruling === "NONE" ? "Voting" : dispute.ruling} · {trimAddress(dispute.hunter)}</span>
                </div>
                <span>{dispute.upheld} / {dispute.dismissed} of {dispute.quorum}</span>
              </div>
            )) : <p>No disputes yet.</p>}
          </div>
        </DataPanel>
      </section>
    </main>
  );
}
