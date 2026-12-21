import {
  messageKinds,
  messageLanes,
  messageResults,
  itemEventTypes,
  itemKinds,
  itemStates,
  itemUrgencies,
} from "@maudecode/cowtail-protocol";
import { v } from "convex/values";

const literals = <T extends string>(values: readonly T[]) =>
  v.union(...values.map((value) => v.literal(value)));

export const messageLaneValidator = literals(messageLanes);
export const messageBriefValidator = v.object({
  kind: literals(messageKinds),
  lane: messageLaneValidator,
  summary: v.string(),
  recommendation: v.optional(v.string()),
  impact: v.optional(v.string()),
  target: v.optional(v.string()),
  version: v.optional(v.string()),
  previousVersion: v.optional(v.string()),
  result: v.optional(literals(messageResults)),
  repeats: v.optional(v.number()),
  expiresAt: v.optional(v.number()),
  related: v.optional(v.number()),
});

export const itemKindValidator = literals(itemKinds);
export const itemUrgencyValidator = literals(itemUrgencies);
export const itemStateValidator = literals(itemStates);
export const itemEventTypeValidator = literals(itemEventTypes);

export const quietHoursValidator = v.object({
  start: v.string(),
  end: v.string(),
  timeZone: v.string(),
});

export const itemActionValidator = v.union(
  v.object({ type: v.literal("approve") }),
  v.object({ type: v.literal("deny") }),
  v.object({ type: v.literal("choose"), options: v.array(v.string()) }),
  v.object({ type: v.literal("reply") }),
  v.object({ type: v.literal("snooze") }),
  v.object({ type: v.literal("ack") }),
  v.object({ type: v.literal("open"), url: v.string() }),
  v.object({
    type: v.literal("run"),
    scriptId: v.string(),
    label: v.string(),
    // The server's calls; the item record replaces whatever a producer sent.
    confirmText: v.optional(v.string()),
    needsAuth: v.optional(v.boolean()),
  }),
);

// The owner's answers; an item with a `replyTo` hands each one to its producer.
export const itemAnswerValidator = v.union(
  v.object({ type: v.literal("ack") }),
  v.object({ type: v.literal("approve") }),
  v.object({ type: v.literal("deny") }),
  v.object({ type: v.literal("choose"), option: v.string() }),
  v.object({ type: v.literal("reply"), text: v.string() }),
);

export const itemFields = {
  source: v.string(),
  kind: itemKindValidator,
  urgency: itemUrgencyValidator,
  critical: v.optional(v.boolean()),
  state: itemStateValidator,
  title: v.string(),
  body: v.string(),
  links: v.array(v.object({ label: v.string(), url: v.string() })),
  context: v.record(v.string(), v.string()),
  dedupeKey: v.optional(v.string()),
  // Present only on general-purpose messages. Keep the original optional title.
  mailboxId: v.optional(v.id("mailboxMessages")),
  message: v.optional(
    v.object({ title: v.optional(v.string()), idempotencyKey: v.optional(v.string()) }),
  ),
  occurrenceCount: v.number(),
  actions: v.array(itemActionValidator),
  replyTo: v.optional(v.record(v.string(), v.any())),
  alertId: v.optional(v.id("alerts")),
  investigationJobId: v.optional(v.id("investigationJobs")),
  expiresAt: v.optional(v.number()),
  snoozedUntil: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
  resolvedAt: v.optional(v.number()),
  answeredAt: v.optional(v.number()),
  // The newest hermes_update, kept as it is written so no reader scans the timeline.
  latestUpdate: v.optional(v.object({ text: v.string(), at: v.number() })),
  // The maintenance window that held back the item's push.
  maintenanceWindowId: v.optional(v.id("maintenanceWindows")),
  // The incident the item belongs to.
  incidentId: v.optional(v.id("incidents")),
  // Alert items: the Alertmanager group of the notification that created the item.
  groupKey: v.optional(v.string()),
  deploymentKey: v.optional(v.string()),
  previousVersion: v.optional(v.string()),
  recoveredDeployment: v.optional(v.string()),
};
