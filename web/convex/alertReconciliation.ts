import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import {
  alertLifecycleDedupeKey,
  resolveAlertLifecyclePatch,
  stableLabelsFingerprint,
} from "./alertLifecycle";
import { patchAlert } from "./alerts";
import { alertmanager, alertmanagerBaseUrl } from "./maintenance";

// A webhook this recent speaks for the alert.
const RECEIVED_GRACE_MS = 2 * 60_000;
// Alertmanager starts with no alerts and learns them as Prometheus sends each again, so its
// list proves nothing until every rule group has had time to.
const RESTART_GRACE_MS = 10 * 60_000;

function awaitsResolution(alert: Doc<"alerts">, now: number) {
  return (
    alert.status === "firing" &&
    alert.source === "alertmanager" &&
    Boolean(alert.alertmanagerFingerprint) &&
    // Cowtail made this fingerprint itself, so Alertmanager's list never has it.
    alert.alertmanagerFingerprint !== stableLabelsFingerprint(alert.labels ?? {}) &&
    alert.startsAt !== undefined &&
    (alert.lastReceivedAt ?? alert.timestamp) <= now - RECEIVED_GRACE_MS
  );
}

export const staleFiringAlerts = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const firing = await ctx.db
      .query("alerts")
      .withIndex("by_status_timestamp", (q) => q.eq("status", "firing"))
      .collect();
    return firing
      .filter((alert) => awaitsResolution(alert, now))
      .map((alert) => ({
        id: alert._id,
        lifecycle: alertLifecycleDedupeKey(alert.alertmanagerFingerprint!, alert.startsAt),
      }));
  },
});

export const resolveMissingAlert = internalMutation({
  args: { id: v.id("alerts"), now: v.number() },
  handler: async (ctx, { id, now }) => {
    const alert = await ctx.db.get(id);
    // A webhook may have reached the alert since Alertmanager's list was read.
    if (!alert || !awaitsResolution(alert, now)) return;
    await patchAlert(
      ctx,
      id,
      resolveAlertLifecyclePatch(
        alert,
        { status: "resolved", endsAt: now },
        {
          outcome: "self-resolved",
          action: "Resolved by Alertmanager state reconciliation (resolved webhook not received).",
        },
      ),
      { actor: "alertmanager-reconciler", now },
    );
  },
});

const staleFiringAlertsRef = makeFunctionReference<
  "query",
  { now: number },
  { id: Id<"alerts">; lifecycle: string }[]
>("alertReconciliation:staleFiringAlerts");
const resolveMissingAlertRef = makeFunctionReference<"mutation", { id: Id<"alerts">; now: number }>(
  "alertReconciliation:resolveMissingAlert",
);

/** The lifecycles Alertmanager holds, silenced and inhibited ones included. */
async function liveLifecycles(): Promise<Set<string>> {
  const response = await alertmanager(
    "/api/v2/alerts?active=true&silenced=true&inhibited=true&unprocessed=true",
    { method: "GET" },
  );
  const alerts: unknown = await response.json();
  if (!Array.isArray(alerts)) throw new Error("Alertmanager sent no list of alerts");
  return new Set(
    alerts.map((alert: { fingerprint?: unknown; startsAt?: unknown } | null) => {
      const startsAt = Date.parse(String(alert?.startsAt));
      if (typeof alert?.fingerprint !== "string" || !alert.fingerprint || Number.isNaN(startsAt)) {
        throw new Error("Alertmanager sent an alert without a fingerprint or start time");
      }
      return alertLifecycleDedupeKey(alert.fingerprint, startsAt);
    }),
  );
}

async function alertmanagerStartedAt(): Promise<number> {
  const response = await alertmanager("/api/v2/status", { method: "GET" });
  // `uptime` is the time Alertmanager started.
  const startedAt = Date.parse(
    ((await response.json()) as { uptime?: string } | null)?.uptime ?? "",
  );
  if (Number.isNaN(startedAt)) throw new Error("Alertmanager sent no start time");
  return startedAt;
}

/**
 * Resolves the firing alerts Alertmanager no longer holds. It sends no resolved webhook for an
 * alert that clears under a silence, and an alert left firing blocks its investigation. Any
 * doubt about Alertmanager's answer throws before the first write. Runs every minute.
 */
export const reconcileFiringAlerts = internalAction({
  args: {},
  handler: async (ctx) => {
    if (!alertmanagerBaseUrl()) return;
    const stale = await ctx.runQuery(staleFiringAlertsRef, { now: Date.now() });
    if (stale.length === 0) return;
    const live = await liveLifecycles();
    const missing = stale.filter(({ lifecycle }) => !live.has(lifecycle));
    if (missing.length === 0) return;
    // Read after the list, so a restart between the two requests still shows.
    if ((await alertmanagerStartedAt()) > Date.now() - RESTART_GRACE_MS) return;
    for (const { id } of missing) {
      await ctx.runMutation(resolveMissingAlertRef, { id, now: Date.now() });
    }
  },
});
