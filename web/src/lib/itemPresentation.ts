import type {
  AlertPipelineState,
  HermesRecentAnswer,
  HermesStatusLevel,
  IncidentState,
  ItemEventRecord,
  ItemInvestigationStep,
  ItemOutcome,
  ItemRecord,
  ItemStanding,
  ItemState,
  ItemStatus,
  ItemUrgency,
  MailboxDelivery,
  MaintenanceWindowRecord,
  MuteDuration,
  RunbookRunStatus,
  SnoozePreset,
} from "@maudecode/cowtail-protocol";
import type { IconName } from "../components/ui/Icon";

// The one table of item wording and tones on the web. The server decides every value; these
// only name and colour them.

export type Tone = "now" | "today" | "ok" | "info" | "muted";

export const toneText: Record<Tone, string> = {
  now: "text-accent",
  today: "text-warn",
  ok: "text-ok",
  info: "text-info",
  muted: "text-gray-600",
};

// A status dot or a bar in the tone's colour.
export const toneFill: Record<Tone, string> = {
  now: "bg-accent",
  today: "bg-warn",
  ok: "bg-ok",
  info: "bg-info",
  muted: "bg-gray-400",
};

// The one symbol a message shows for its item's status, named for screen readers.
export const itemStatusMark: Record<ItemStatus, { icon: IconName; label: string; tone: Tone }> = {
  needs_you: { icon: "alert", label: "Needs you", tone: "today" },
  in_progress: { icon: "clock", label: "In progress", tone: "muted" },
  handled: { icon: "check", label: "Handled", tone: "ok" },
};

export const urgencyTone: Record<ItemUrgency, Tone> = {
  now: "now",
  today: "today",
  whenever: "muted",
};

export const stateTone: Record<ItemState, Tone> = {
  open: "muted",
  acked: "info",
  snoozed: "muted",
  resolved: "ok",
  expired: "muted",
};

export const outcomeTone: Record<ItemOutcome, Tone> = {
  fixed: "ok",
  "self-resolved": "info",
  noise: "muted",
  escalated: "today",
  other: "muted",
};

// The server's standing, which heads an item's page, in the iOS app's words.
export const standingPresentation: Record<ItemStanding, { label: string; tone: Tone }> = {
  fixed: { label: "Fixed", tone: "ok" },
  "self-resolved": { label: "Resolved on its own", tone: "ok" },
  escalated: { label: "Escalated to you", tone: "today" },
  noise: { label: "Marked as noise", tone: "muted" },
  queued: { label: "Waiting for Hermes", tone: "info" },
  investigating: { label: "Hermes is investigating", tone: "info" },
  "investigation-failed": { label: "Investigation failed", tone: "now" },
  "needs-owner": { label: "Needs you", tone: "today" },
  open: { label: "Open", tone: "muted" },
  acked: { label: "Acknowledged", tone: "info" },
  read: { label: "Read", tone: "muted" },
  snoozed: { label: "Snoozed", tone: "muted" },
  resolved: { label: "Resolved", tone: "ok" },
  expired: { label: "Expired", tone: "muted" },
};

// The outcome bar's colours, in the mockup's order.
export const outcomeColor: Record<ItemOutcome, string> = {
  fixed: "var(--color-ok)",
  "self-resolved": "var(--color-info)",
  noise: "var(--color-gray-400)",
  escalated: "var(--color-warn)",
  other: "var(--color-gray-200)",
};

export const snoozePresetLabel: Record<SnoozePreset, string> = {
  "1h": "1 hour",
  "4h": "4 hours",
  tomorrow: "Tomorrow",
  next_monday: "Next Monday",
};

export const muteDurationLabel: Record<MuteDuration, string> = {
  hour: "For 1 hour",
  morning: "Until tomorrow morning",
  indefinite: "Until I turn it back on",
};

// The message page's line on what became of its notification.
export function deliveryLine(delivery: MailboxDelivery, sender: string) {
  if (delivery.outcome === "sent") return "Notified";
  if (delivery.outcome === "failed") return "Notification failed";
  if (delivery.outcome === "pending") return "Notification pending";
  const why =
    delivery.reason &&
    {
      source_muted: `${sender} is muted`,
      workload_muted: "its workload is muted",
      whenever: "low urgency",
      maintenance: "maintenance window",
      handled: "handled before it was sent",
    }[delivery.reason];
  return why ? `Saved quietly · ${why}` : "Saved quietly";
}

export const investigationLabel: Record<ItemInvestigationStep, string> = {
  queued: "investigation queued",
  investigating: "investigating",
  failed: "investigation failed",
};

export const pipelineLabel: Record<AlertPipelineState, string> = {
  ok: "Pipeline ok",
  silent: "Pipeline silent",
  not_configured: "Pipeline not set up",
};

export const pipelineTone: Record<AlertPipelineState, Tone> = {
  ok: "ok",
  silent: "now",
  not_configured: "muted",
};

export const hermesLevelTone: Record<HermesStatusLevel, Tone> = {
  green: "ok",
  amber: "today",
  red: "now",
};

// The owner's answer, in a word or the words they chose.
export function answerResult(answer: HermesRecentAnswer["answer"]): { label: string; tone: Tone } {
  switch (answer.type) {
    case "approve":
      return { label: "approved", tone: "ok" };
    case "deny":
      return { label: "denied", tone: "now" };
    case "ack":
      return { label: "acknowledged", tone: "muted" };
    case "choose":
      return { label: answer.option, tone: "muted" };
    case "reply":
      return { label: answer.text, tone: "muted" };
  }
}

// An item's state in a word. The server keeps an item that reading cleared as acked.
export function stateLabel({ state, standing }: ItemRecord) {
  return standing === "read" ? "read" : state;
}

// How a closed item ended: its outcome, or its state when it has none.
export function itemResult(item: ItemRecord): { label: string; tone: Tone } {
  return item.outcome
    ? { label: item.outcome, tone: outcomeTone[item.outcome] }
    : { label: stateLabel(item), tone: stateTone[item.state] };
}

function text(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

// What happened, in the owner's words, from the event's payload.
export function eventText({ type, actor, payload }: ItemEventRecord): string {
  switch (type) {
    case "created":
      return text(payload.state) ? `Created, ${text(payload.state)}` : "Created";
    case "repeated":
      return text(payload.occurrenceCount)
        ? `Happened again, ×${text(payload.occurrenceCount)}`
        : "Happened again";
    case "dispatched":
      return "Investigation sent to Hermes";
    case "hermes_update":
      return text(payload.text) ?? "";
    case "notified": {
      // The server records what it decided: pushed, or skipped, batched or held and why.
      const decision = text(payload.decision);
      if (!decision || decision === "pushed") return "Push sent";
      const why = text(payload.why)?.replaceAll("_", " ");
      return [decision[0].toUpperCase() + decision.slice(1), why].filter(Boolean).join(" · ");
    }
    case "action_taken": {
      const detail = text(payload.option) ?? text(payload.text);
      const action = `${actor} · ${text(payload.type) ?? "action"}`;
      return detail ? `${action}: ${detail}` : action;
    }
    case "run_started":
      return `${text(payload.scriptName) ?? "Script"} started`;
    case "run_finished": {
      const outcome =
        text(payload.exitCode) === undefined ? "outcome unknown" : `exit ${text(payload.exitCode)}`;
      const result = `${text(payload.scriptName) ?? "Script"} · ${outcome}`;
      const excerpt = text(payload.excerpt);
      return excerpt ? `${result}\n${excerpt}` : result;
    }
    case "item_added":
    case "item_removed":
      return text(payload.reason) ?? "";
    case "postmortem_written":
      return "Hermes wrote the postmortem";
    case "state_changed":
    case "resolved":
      return [
        [text(payload.from), text(payload.to)].filter(Boolean).join(" → "),
        text(payload.reason),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export const eventTone: Record<ItemEventRecord["type"], Tone> = {
  created: "now",
  repeated: "now",
  dispatched: "info",
  hermes_update: "info",
  notified: "muted",
  action_taken: "today",
  state_changed: "muted",
  resolved: "ok",
  run_started: "today",
  run_finished: "info",
  item_added: "now",
  item_removed: "muted",
  postmortem_written: "info",
};

// A timeline event's heading, worded as the iOS app words it.
export const eventTypeLabel: Record<ItemEventRecord["type"], string> = {
  created: "Arrived",
  repeated: "Happened again",
  dispatched: "Sent to Hermes",
  hermes_update: "Hermes",
  notified: "Notification",
  action_taken: "Answer",
  state_changed: "State changed",
  resolved: "Resolved",
  run_started: "Script started",
  run_finished: "Script finished",
  item_added: "Added to incident",
  item_removed: "Removed from incident",
  postmortem_written: "Postmortem",
};

export const incidentStateTone: Record<IncidentState, Tone> = {
  open: "now",
  resolved: "ok",
};

export function memberCountText(count: number) {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

// A runbook run's status, and the exit code's tone once it ended.
export const runStatusTone: Record<RunbookRunStatus, Tone> = {
  queued: "muted",
  running: "today",
  succeeded: "ok",
  failed: "now",
  unknown: "today",
};

// What a maintenance window silences: all alerts or its label matchers, then the other
// sources it holds back.
export function maintenanceScope(window: MaintenanceWindowRecord) {
  const parts = [
    ...(window.allAlerts ? ["All alerts"] : []),
    ...window.matchers.map(({ label, value }) => `${label}=${value}`),
    ...window.heldSources.map((source) => (source === "*" ? "every source" : source)),
  ];
  return parts.join(", ");
}
