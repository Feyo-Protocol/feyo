"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { ServiceState, ServiceStatus } from "../../lib/stellar/network-status";
import {
  createServiceStatusPoller,
  createStellarStatusReader,
  type ServiceStatusPoller,
  type StellarServicesSnapshot,
} from "../../lib/reliability/service-status-polling";

const STATE_TONE: Record<ServiceState, string> = {
  working: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  slow: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  unavailable: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  unknown: "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]",
};

function ServiceStatusCard({ status, detailed }: { status: ServiceStatus; detailed: boolean }) {
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{status.service}</span>
        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATE_TONE[status.state]}`}
        >
          {status.label}
        </span>
      </div>
      <dl className={detailed ? "mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3" : "mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--muted)]"}>
        <div>
          <dt className="inline text-[var(--muted)]">Latest ledger: </dt>
          <dd className="inline font-mono">
            {status.latestLedger !== undefined ? `#${status.latestLedger}` : "Unavailable"}
          </dd>
        </div>
        {status.ledgerAgeSeconds !== undefined && (
          <div>
            <dt className="inline text-[var(--muted)]">Ledger age: </dt>
            <dd className="inline font-mono">{status.ledgerAgeSeconds}s</dd>
          </div>
        )}
        {status.typicalFeeStroops !== undefined && (
          <div>
            <dt className="inline text-[var(--muted)]">Typical fee: </dt>
            <dd className="inline font-mono">{status.typicalFeeStroops} stroops</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export interface ServiceStatusBannerProps {
  variant?: "compact" | "detailed";
  initialSnapshot?: StellarServicesSnapshot | null;
  readStatus?: () => Promise<StellarServicesSnapshot>;
  intervalMs?: number;
}

/**
 * Displays read-only Stellar Testnet Horizon and RPC service health.
 * Information only: never allows or blocks payments, and pauses periodic
 * refresh while the browser tab is hidden.
 */
export function ServiceStatusBanner({
  variant = "compact",
  initialSnapshot = null,
  readStatus,
  intervalMs = 30_000,
}: ServiceStatusBannerProps) {
  const [snapshot, setSnapshot] = useState<StellarServicesSnapshot | null>(initialSnapshot);
  const [refreshing, setRefreshing] = useState(false);
  const pollerRef = useRef<ServiceStatusPoller | null>(null);

  useEffect(() => {
    const reader = readStatus ?? createStellarStatusReader();
    const poller = createServiceStatusPoller({
      readStatus: async () => {
        setRefreshing(true);
        try {
          return await reader();
        } finally {
          setRefreshing(false);
        }
      },
      onUpdate: (next) => setSnapshot(next),
      intervalMs,
    });
    pollerRef.current = poller;
    poller.start();
    return () => {
      poller.stop();
      pollerRef.current = null;
    };
  }, [intervalMs, readStatus]);

  const detailed = variant === "detailed";

  if (!detailed) {
    return (
      <section
        aria-label="Stellar Testnet service status"
        className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="uppercase tracking-[.12em] text-[var(--muted)]">
              Testnet services
            </strong>
            {snapshot ? (
              <>
                <span className={`rounded-full border px-2 py-0.5 font-semibold ${STATE_TONE[snapshot.horizon.state]}`}>
                  {snapshot.horizon.label}
                  {snapshot.horizon.latestLedger !== undefined ? ` · #${snapshot.horizon.latestLedger}` : ""}
                  {snapshot.horizon.typicalFeeStroops ? ` · ${snapshot.horizon.typicalFeeStroops} stroops` : ""}
                </span>
                <span className={`rounded-full border px-2 py-0.5 font-semibold ${STATE_TONE[snapshot.rpc.state]}`}>
                  {snapshot.rpc.label}
                  {snapshot.rpc.latestLedger !== undefined ? ` · #${snapshot.rpc.latestLedger}` : ""}
                </span>
              </>
            ) : (
              <span className="text-[var(--muted)]">Checking Horizon and Stellar RPC…</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[var(--muted)]">Information only</span>
            <Link href="/status" className="font-semibold text-[var(--accent)] hover:underline">
              Service status ↗
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Stellar Testnet service status details" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[var(--muted)]">
          Read-only health of public Stellar Testnet Horizon and Soroban RPC. Status is information only and never allows or blocks a payment. Automatic refresh pauses while this tab is hidden.
        </p>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void pollerRef.current?.refreshNow()}
          className="rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm font-semibold hover:bg-[var(--accent-soft)] disabled:opacity-60"
        >
          {refreshing ? "Checking…" : "Refresh status"}
        </button>
      </div>

      {snapshot ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <ServiceStatusCard status={snapshot.horizon} detailed />
          <ServiceStatusCard status={snapshot.rpc} detailed />
        </div>
      ) : (
        <p className="rounded-lg border border-[var(--line)] p-4 text-sm text-[var(--muted)]">
          Checking Stellar Testnet Horizon and Stellar RPC…
        </p>
      )}

      {snapshot && (
        <p className="text-xs text-[var(--muted)]">
          Last checked: <span className="font-mono">{snapshot.checkedAtIso}</span> · Stellar Testnet, no real value.
        </p>
      )}
    </section>
  );
}
