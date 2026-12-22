import {
  itemOutcomes,
  type MessageBrief,
  type ItemAction,
  type ItemAvailableAction,
  type ItemInvestigationStep,
  type ItemKind,
  type ItemOutcome,
  type ItemStanding,
  type ItemState,
  type ItemStatus,
  type ItemUrgency,
  type SnoozePreset,
} from "@maudecode/cowtail-protocol";

import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { newestInvestigationJob } from "./alertLifecycle";
import { addDaysToDateOnly, dateOnlyForInstant, zonedDateTimeToUtcTimestamp } from "./roundup";

// The states the apps derived on the client before items existed. The server owns them now.
export type AlertWorkflowState =
  | "investigationFailed"
  | "needsReview"
  | "investigating"
  | "queued"
  | "monitoring"
  | "active"
  | "recovered"
  | "fixed"
  | "classifiedNoise"
  | "recorded";

export type AlertWorkflowInput = {
  status: string;
  outcome: string;
  ownerDisposition?: "noise" | "escalated";
};

export function alertWorkflowState(
  alert: AlertWorkflowInput,
  investigationStatus?: string,
): AlertWorkflowState {
  if (alert.ownerDisposition === "noise" || alert.outcome === "noise") return "classifiedNoise";
  if (alert.ownerDisposition === "escalated") return "needsReview";
  if (alert.status === "resolved") {
    if (alert.outcome === "escalated") return "needsReview";
    return alert.outcome === "fixed" ? "fixed" : "recovered";
  }
  if (alert.outcome === "self-resolved") return "recovered";
  if (investigationStatus === "deadletter" || investigationStatus === "failed") {
    return "investigationFailed";
  }
  if (alert.outcome === "escalated") return "needsReview";
  if (investigationStatus === "claimed") return "investigating";
  if (investigationStatus === "queued") return "queued";
  if (alert.status === "firing") return alert.outcome === "fixed" ? "monitoring" : "active";
  return alert.outcome === "fixed" ? "fixed" : "recorded";
}

const closedWorkflowStates = new Set<AlertWorkflowState>([
  "recovered",
  "fixed",
  "classifiedNoise",
  "recorded",
]);

export function alertItemState(workflow: AlertWorkflowState): "open" | "resolved" {
  return closedWorkflowStates.has(workflow) ? "resolved" : "open";
}

export function alertItemUrgency(severity: string): ItemUrgency {
  switch (severity.toLowerCase()) {
    case "critical":
      return "now";
    case "warning":
      return "today";
    default:
      return "whenever";
  }
}

export const terminalItemStates = new Set<ItemState>(["resolved", "expired"]);

// The owner's calls on an alert: a retry once its newest investigation is no longer queued
// or running, as alerts.applyOwnerAction accepts; noise and escalation always.
export function alertOwnerActions(jobs: { status: string }[]) {
  const running = jobs.some((job) => job.status === "queued" || job.status === "claimed");
  return [
    ...(jobs.length > 0 && !running ? (["retry-investigation"] as const) : []),
    "mark-noise" as const,
    "escalate" as const,
  ];
}

const answerTypes = new Set(["approve", "deny", "choose", "reply"]);

// Whether the item's sender waits for the owner's response: it declared an answer, or an ack
// that goes back to it. An ack without `replyTo` goes nowhere.
export function awaitsResponse(item: {
  actions: ItemAction[];
  replyTo?: Record<string, unknown>;
}): boolean {
  return item.actions.some(
    ({ type }) => answerTypes.has(type) || (type === "ack" && item.replyTo !== undefined),
  );
}

// Whether reading the item clears it: nobody waits for a response, and Hermes is not still on
// its alert. An alert read too early would hide what Hermes finds next.
export function readClears(
  item: { actions: ItemAction[]; replyTo?: Record<string, unknown> },
  alertWorkflow?: AlertWorkflowState,
): boolean {
  return !awaitsResponse(item) && (!alertWorkflow || alertNeedsOwner(alertWorkflow));
}

const alertNeedsOwner = (workflow: AlertWorkflowState) =>
  workflow === "needsReview" || workflow === "investigationFailed";

// What the owner can do with an item now: what its producer declared, and Cowtail's own
// actions. An item whose sender waits for a response takes an ack, for one answered elsewhere,
// and keeps its answers once acked. An item that reading clears takes Read instead. Snooze
// stays until the item is answered or closed. A closed item keeps only its links.
export function itemAvailableActions(
  item: {
    kind: ItemKind;
    state: ItemState;
    deploymentKey?: string;
    actions: ItemAction[];
    replyTo?: Record<string, unknown>;
    answeredAt?: number;
  },
  alertWorkflow?: AlertWorkflowState,
): ItemAvailableAction[] {
  if (terminalItemStates.has(item.state)) {
    return item.actions.filter((action) => action.type === "open");
  }
  const answered = item.answeredAt !== undefined;
  const acks = awaitsResponse(item) && item.state !== "acked";
  const declared = item.actions.filter(
    ({ type }) => (type !== "ack" || acks) && !(answered && answerTypes.has(type)),
  );
  if (item.state === "snoozed") return [...declared, { type: "unsnooze" }];
  if (answered) return declared;
  const declares = (type: string) => declared.some((action) => action.type === type);
  const reads = item.state === "open" && readClears(item, alertWorkflow);
  const snoozes = !declares("snooze") && !(item.deploymentKey && item.kind === "done");
  return [
    ...declared,
    ...(acks && !declares("ack") ? [{ type: "ack" } as const] : []),
    ...(reads ? [{ type: "read" } as const] : []),
    ...(snoozes ? [{ type: "snooze" } as const] : []),
  ];
}

// An open item the owner has not answered: its delivered notification stays on the device.
export function itemIsLive(item: { state: ItemState; answeredAt?: number }): boolean {
  return item.state === "open" && item.answeredAt === undefined;
}

// An item linked to an alert follows the alert's workflow; every other item follows its
// kind and urgency until the owner answers it.
export function itemNeedsOwner(
  item: { state: ItemState; kind: ItemKind; urgency: ItemUrgency; answeredAt?: number },
  alertWorkflow?: AlertWorkflowState,
): boolean {
  if (!itemIsLive(item)) return false;
  if (alertWorkflow) return alertNeedsOwner(alertWorkflow);
  return item.kind === "approval" || item.kind === "question" || item.urgency === "now";
}

const investigationSteps: Partial<Record<AlertWorkflowState, ItemInvestigationStep>> = {
  queued: "queued",
  investigating: "investigating",
  investigationFailed: "failed",
};

export function itemInvestigationStep(
  workflow: AlertWorkflowState | undefined,
): ItemInvestigationStep | undefined {
  return workflow ? investigationSteps[workflow] : undefined;
}

// The one value that heads an item's page. An outcome with a name of its own leads, then what
// the owner did with it, then how far Hermes has got, so a failed investigation shows as that
// and not only as needing the owner.
export function itemStanding(item: {
  state: ItemState;
  awaitsResponse: boolean;
  needsOwner: boolean;
  investigationStep?: ItemInvestigationStep;
  outcome?: ItemOutcome;
}): ItemStanding {
  if (item.outcome && item.outcome !== "other") return item.outcome;
  if (item.state === "acked") return item.awaitsResponse ? "acked" : "read";
  if (item.investigationStep === "failed") return "investigation-failed";
  if (item.investigationStep) return item.investigationStep;
  return item.needsOwner ? "needs-owner" : item.state;
}

// The one place an item's standing is worked out, for its page and its mailbox message alike.
export async function itemStandingOf(ctx: QueryCtx, item: Doc<"items">) {
  const context = await alertContext(ctx, item);
  const needsOwner = itemNeedsOwner(item, context.workflow);
  const investigationStep = terminalItemStates.has(item.state)
    ? undefined
    : itemInvestigationStep(context.workflow);
  const resolvedAt = item.state === "resolved" ? item.resolvedAt : undefined;
  const outcome = resolvedAt === undefined ? undefined : itemOutcome(item, context.alert ?? null);
  const standing = itemStanding({
    state: item.state,
    awaitsResponse: awaitsResponse(item),
    needsOwner,
    investigationStep,
    outcome,
  });
  return { ...context, needsOwner, investigationStep, resolvedAt, outcome, standing };
}

export async function alertContext(ctx: QueryCtx, item: Doc<"items">) {
  if (!item.alertId) return {};
  const alertId = item.alertId;
  const alert = await ctx.db.get(alertId);
  if (!alert) return {};
  const jobs = await ctx.db
    .query("investigationJobs")
    .withIndex("by_alertId", (q) => q.eq("alertId", alertId))
    .collect();
  return {
    alert,
    jobs,
    workflow: alertWorkflowState(alert, newestInvestigationJob(jobs)?.status),
  };
}

const statusByStanding: Record<ItemStanding, ItemStatus> = {
  fixed: "handled",
  "self-resolved": "handled",
  noise: "handled",
  resolved: "handled",
  expired: "handled",
  acked: "handled",
  read: "handled",
  queued: "in_progress",
  investigating: "in_progress",
  open: "in_progress",
  snoozed: "in_progress",
  "needs-owner": "needs_you",
  "investigation-failed": "needs_you",
  escalated: "needs_you",
};

// A mailbox message's item at a glance, from its standing so the two never disagree.
export function itemStatus(standing: ItemStanding): ItemStatus {
  return statusByStanding[standing];
}

const knownOutcomes = new Set<string>(itemOutcomes);

// An owner's noise call outranks every other outcome, as in alertWorkflowState. An item
// without an alert reports the disposition its producer set in its context.
export function itemOutcome(
  item: { context: Record<string, string> },
  alert: AlertWorkflowInput | null,
): ItemOutcome {
  const outcome = alert
    ? alert.ownerDisposition === "noise" || alert.outcome === "noise"
      ? "noise"
      : (alert.ownerDisposition ?? alert.outcome)
    : item.context.disposition;
  return outcome !== undefined && knownOutcomes.has(outcome) ? (outcome as ItemOutcome) : "other";
}

const HOUR_MS = 60 * 60 * 1000;

// `hour:minute` in `timeZone` on the local day `daysAhead` after `now`'s.
export function localTimeOn(
  now: number,
  timeZone: string,
  daysAhead: number,
  hour: number,
  minute: number,
) {
  const today = dateOnlyForInstant(new Date(now), timeZone);
  const [year, month, day] = addDaysToDateOnly(today, daysAhead).split("-").map(Number);
  return zonedDateTimeToUtcTimestamp(year, month, day, hour, minute, 0, timeZone);
}

// The snooze picker's presets in `timeZone`: an hour and four hours from now, and 09:00
// tomorrow and on the first Monday after today.
export function snoozeOptions(
  now: number,
  timeZone: string,
): { preset: SnoozePreset; until: number }[] {
  const today = dateOnlyForInstant(new Date(now), timeZone);
  const nineAm = (daysAhead: number) => localTimeOn(now, timeZone, daysAhead, 9, 0);
  const [year, month, day] = today.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return [
    { preset: "1h", until: now + HOUR_MS },
    { preset: "4h", until: now + 4 * HOUR_MS },
    { preset: "tomorrow", until: nineAm(1) },
    { preset: "next_monday", until: nineAm((8 - weekday) % 7 || 7) },
  ];
}

// Keep the rule identifier in storage for filtering and historical matching.
export function memoryNode(name: string, node?: string) {
  return [
    "NodeMemoryPressure",
    "KubeNodeMemoryPressure",
    "NodeMemoryHighUtilization",
    "HostOutOfMemory",
  ].includes(name) &&
    node &&
    /^[a-z0-9][a-z0-9.-]{0,252}$/i.test(node)
    ? node
    : undefined;
}

export function itemTitle(item: Pick<Doc<"items">, "title" | "alertId" | "context">) {
  if (!item.alertId) return item.title;
  const node = memoryNode(item.title, item.context.node);
  if (node) return `High memory usage on ${node}`;
  if (item.title === "KubePodCrashLooping" && item.context.pod)
    return `${item.context.pod} keeps restarting`;
  return item.title;
}

// An alert item's second line: where it fired.
export function itemSubtitle(item: { context: Record<string, string>; kind: ItemKind }) {
  if (item.kind !== "alert") return undefined;
  const parts = [item.context.namespace, item.context.node].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : undefined;
}

// The Mac deployer identifies one attempt by app, repository and tag. Keep the repository
// and target to correlate versions, never merge two producers on an app name alone.
export function deploymentKey(item: {
  source: string;
  kind: ItemKind;
  context?: Record<string, string>;
  dedupeKey?: string;
}) {
  const { app, tag, environment, host } = item.context ?? {};
  const prefix = `deployer:${app}:`;
  const suffix = `:${tag}`;
  if (
    !app ||
    !tag ||
    !item.dedupeKey?.startsWith(prefix) ||
    !item.dedupeKey.endsWith(suffix) ||
    (item.kind !== "done" && item.kind !== "failure")
  )
    return;
  const repository = item.dedupeKey.slice(prefix.length, -suffix.length);
  return repository ? JSON.stringify([item.source, app, repository, environment, host]) : undefined;
}

// What changed, where it belongs, and what the owner can do. This is shared by the
// notification, the list preview, and the open reader. Reading never settles a decision.
export function messageBrief(
  item: Doc<"items">,
  status: Awaited<ReturnType<typeof itemStandingOf>>,
  related?: number,
): MessageBrief {
  const { alert, standing, needsOwner } = status;
  const { context, kind } = item;
  const shared = {
    repeats: item.occurrenceCount > 1 ? item.occurrenceCount : undefined,
    related: related && related > 1 ? related : undefined,
  };
  const owner = itemIsLive(item) && (needsOwner || itemStatus(standing) === "needs_you");
  const settled = itemStatus(standing) === "handled";
  const summary = Array.from(item.latestUpdate?.text || item.body || item.title)
    .slice(0, 220)
    .join("");
  if (item.deploymentKey || deploymentKey(item)) {
    const failed = kind === "failure";
    const recovered = item.recoveredDeployment;
    const version = recovered || context.tag;
    const previousVersion = recovered && failed ? context.tag : item.previousVersion;
    const change =
      previousVersion && previousVersion !== version ? `${previousVersion} → ${version}` : version;
    return {
      ...shared,
      kind: "deployment",
      target: context.app,
      version,
      previousVersion,
      lane: owner ? "attention" : "settled",
      result: recovered ? "recovered" : failed ? "failed" : "succeeded",
      summary: recovered
        ? `Installation recovered · ${change}`
        : failed
          ? `Install failed · ${version}`
          : `Installed · ${change}`,
      impact: context.changes,
      recommendation: owner
        ? context.recommendation || "Check the install log before retrying."
        : undefined,
    };
  }
  if (kind === "approval" || kind === "question") {
    return {
      ...shared,
      kind: "decision",
      lane: owner ? "attention" : settled ? "settled" : "following",
      expiresAt: owner ? item.expiresAt : undefined,
      target: context.target || context.namespace,
      impact: context.impact || context.consequence,
      recommendation: context.recommendation,
      summary: item.answeredAt
        ? "Answer sent"
        : standing === "expired"
          ? "Request expired"
          : summary,
    };
  }
  if (alert) {
    const recovered = alert.status === "resolved" || alert.outcome === "self-resolved";
    const failed = standing === "investigation-failed";
    const reason = alert.rootCause?.trim();
    const job = status.jobs && newestInvestigationJob(status.jobs);
    const progress =
      !item.latestUpdate && job?.status === "claimed"
        ? `Hermes is investigating · Attempt ${job.attempts} of ${job.maxAttempts}`
        : !item.latestUpdate && job?.status === "queued"
          ? job.attempts
            ? "Waiting for the next investigation attempt"
            : "Waiting for Hermes to start"
          : summary;
    const recommendation = owner
      ? failed
        ? "Retry the investigation or escalate it for review."
        : context.recommendation || "Review the findings."
      : undefined;
    return {
      ...shared,
      kind: "alert",
      lane: owner ? "attention" : recovered || settled ? "settled" : "following",
      result: recovered ? "recovered" : failed ? "failed" : undefined,
      target: alert.node || alert.namespace,
      summary: (recovered
        ? `Recovered · ${reason || summary}`
        : failed
          ? "Investigation failed · Review needed"
          : reason || progress
      ).slice(0, 220),
      recommendation,
    };
  }
  return {
    ...shared,
    kind: item.message || kind === "fyi" ? "message" : "task",
    lane: owner
      ? "attention"
      : settled || kind === "done"
        ? "settled"
        : item.latestUpdate
          ? "following"
          : "recent",
    summary,
    recommendation: context.recommendation,
  };
}
