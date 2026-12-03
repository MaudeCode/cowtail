import {
  itemOutcomes,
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

// Approvals and questions wait on the owner's answer, so an ack would drop them unanswered;
// every other kind is acknowledged, from the push and from the item alike.
export function itemKindTakesAck(kind: ItemKind): boolean {
  return kind !== "approval" && kind !== "question";
}

// What the owner can do with an item now: what its producer declared, and Cowtail's own
// Acknowledge, Snooze and Unsnooze wherever applyAction takes them. A closed item keeps only
// its links, and an answered item takes no second answer and gets no Acknowledge or Snooze.
export function itemAvailableActions(item: {
  kind: ItemKind;
  state: ItemState;
  actions: ItemAction[];
  answeredAt?: number;
}): ItemAvailableAction[] {
  if (terminalItemStates.has(item.state)) {
    return item.actions.filter((action) => action.type === "open");
  }
  const answered = item.answeredAt !== undefined;
  const declared = answered
    ? item.actions.filter((action) => !answerTypes.has(action.type))
    : item.actions;
  if (item.state === "snoozed") return [...declared, { type: "unsnooze" }];
  if (answered) return declared;
  if (item.state === "acked") return declared.filter((action) => action.type !== "ack");
  const declares = (type: string) => declared.some((action) => action.type === type);
  return [
    ...declared,
    ...(itemKindTakesAck(item.kind) && !declares("ack") ? [{ type: "ack" } as const] : []),
    ...(declares("snooze") ? [] : [{ type: "snooze" } as const]),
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
  if (alertWorkflow) {
    return alertWorkflow === "needsReview" || alertWorkflow === "investigationFailed";
  }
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

// The one value that heads an item's page. An outcome with a name of its own leads, then how
// far Hermes has got, so a failed investigation shows as that and not only as needing the owner.
export function itemStanding(item: {
  state: ItemState;
  needsOwner: boolean;
  investigationStep?: ItemInvestigationStep;
  outcome?: ItemOutcome;
}): ItemStanding {
  if (item.outcome && item.outcome !== "other") return item.outcome;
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
  const standing = itemStanding({ state: item.state, needsOwner, investigationStep, outcome });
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

// An alert item's second line: where it fired.
export function itemSubtitle(item: { context: Record<string, string>; kind: ItemKind }) {
  if (item.kind !== "alert") return undefined;
  const parts = [item.context.namespace, item.context.node].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : undefined;
}
