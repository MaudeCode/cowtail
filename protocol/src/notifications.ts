import { z } from "zod";

import { itemSourceSchema, itemUrgencySchema, webUrlSchema } from "./items.ts";
import { sourceInfoSchema } from "./sources.ts";
import {
  dateOnlyStringSchema,
  jsonObjectSchema,
  nonEmptyStringSchema,
  timeZoneSchema,
  timestampSchema,
} from "./shared.ts";

// How long a mute lasts: an hour, until the next morning (the end of quiet hours when they
// are set, else 08:00, in the account's time zone), or until it is turned off.
export const muteDurations = ["hour", "morning", "indefinite"] as const;
export const muteDurationSchema = z.enum(muteDurations).meta({ id: "MuteDuration" });
// One choice of the mute menu with the time the server would end it; `indefinite` has none.
export const muteOptionSchema = z
  .object({ duration: muteDurationSchema, until: timestampSchema.optional() })
  .meta({ id: "MuteOption" });

export const serviceModeSchema = z.enum(["all", "urgent_only", "muted"]);

// The window the Services list counts notifications over.
export const SERVICE_COUNT_WINDOW_DAYS = 7;

// One workload inside a service, as the server derives it from an alert's producer labels:
// `key` is stable across alerts, `name` is what a screen shows, and `notificationsEnabled` is
// whether the owner left the workload unmuted.
export const workloadSchema = z
  .object({
    key: nonEmptyStringSchema,
    name: nonEmptyStringSchema,
    notificationsEnabled: z.boolean(),
  })
  .meta({ id: "Workload" });

export const serviceNotificationPreferenceSchema = sourceInfoSchema
  .extend({
    revision: z.number().int().nonnegative().optional(),
    notificationsEnabled: z.boolean(),
    allowUrgentWhileMuted: z.boolean(),
    // Stop at the first push of an urgent item instead of re-sending it.
    alertOnce: z.boolean(),
    // Whether to show the switch. The owner can opt into urgent repeats before the first one.
    alertOnceOffered: z.boolean(),
    mode: serviceModeSchema,
    // Visible pushes that reached a device in the window, and how many of them were re-sends.
    notificationCount: z.number().int().nonnegative(),
    resendCount: z.number().int().nonnegative(),
    // When the current mute ends. Absent while notifications are on or the mute has no end;
    // a mute past its end reads as notifications on.
    mutedUntil: timestampSchema.optional(),
    // The mute menu's choices, in order.
    muteOptions: z.array(muteOptionSchema),
    // The workloads muted inside the service. Present only on a service whose messages can
    // name a workload.
    mutedWorkloads: z.array(workloadSchema).optional(),
  })
  .meta({ id: "ServiceNotificationPreference" });
export const serviceSortSchema = z.enum(["name", "notifications"]);
export const servicePreferencesQuerySchema = z.object({
  cursor: nonEmptyStringSchema.optional(),
  q: z.string().optional(),
  mode: serviceModeSchema.optional(),
  // `notifications` lists the most notifying first, in one page.
  sort: serviceSortSchema.optional(),
});
export const servicePreferencesPageSchema = z.object({
  ok: z.literal(true),
  services: z.array(serviceNotificationPreferenceSchema),
  nextCursor: nonEmptyStringSchema.optional(),
});
export const servicePreferenceResponseSchema = z.object({
  ok: z.literal(true),
  service: serviceNotificationPreferenceSchema,
  // After a workload write, that workload as the service now holds it.
  workload: workloadSchema.optional(),
});
// A write of `notificationsEnabled` replaces any earlier end: a mute without a `duration`
// lasts until it is turned off. An Undo sends back the end it replaced as `mutedUntil`.
// With `workload`, a key from a message or the service's `mutedWorkloads`, the change is that
// workload's notifications inside the service: only `notificationsEnabled` applies, and a
// workload mute has no end.
export const servicePreferenceUpdateSchema = z
  .strictObject({
    field: z.enum(["notificationsEnabled", "allowUrgentWhileMuted", "alertOnce"]),
    enabled: z.boolean(),
    workload: nonEmptyStringSchema.optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    duration: muteDurationSchema.optional(),
    mutedUntil: timestampSchema.optional(),
  })
  .refine(
    (update) =>
      (update.duration === undefined && update.mutedUntil === undefined) ||
      (update.field === "notificationsEnabled" && !update.enabled && !update.workload),
    { message: "An end applies only to a service mute", path: ["duration"] },
  )
  .refine((update) => update.duration === undefined || update.mutedUntil === undefined, {
    message: "Send a duration or an end, not both",
    path: ["mutedUntil"],
  });

const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM");

// Quiet hours hold back `today` pushes; a window whose end comes before its start runs past
// midnight.
export const quietHoursSchema = z
  .object({
    start: clockTimeSchema,
    end: clockTimeSchema,
    timeZone: timeZoneSchema,
  })
  .refine((hours) => hours.start !== hours.end, "Quiet hours need a start and end that differ");

// Keyed by `source` or `source:kind`; the more specific key wins when an item is created.
export const urgencyOverridesSchema = z
  .record(itemSourceSchema, itemUrgencySchema)
  .refine((overrides) => Object.keys(overrides).length <= 100, "At most 100 overrides");

export const notificationPreferencesSchema = z.object({
  dailyRoundupEnabled: z.boolean(),
  quietHours: quietHoursSchema.nullable(),
  urgencyOverrides: urgencyOverridesSchema,
  // Only matching "now" rules are eligible. Absent on older servers and clients.
  criticalOverrides: z.array(itemSourceSchema).max(100).optional(),
  requireAuthForApprovals: z.boolean(),
});

export const criticalAlertPayload = {
  "interruption-level": "critical",
  sound: { critical: 1, name: "default", volume: 1 },
} as const;

// Message-only and batch pushes report dismissal without offering item actions.
export const mailboxNotificationCategory = "MAILBOX";
export const mailboxBatchCategory = "MAILBOX_BATCH";

// The iOS notification category each item push carries; the app registers one per value.
// An approval goes as ITEM_APPROVAL_AUTH while the owner requires Face ID for approvals, so
// every device asks for it on the lock screen whatever settings it last loaded. ITEM_QUESTION
// goes only with a question its producer takes a reply to, and ITEM_ACK with any other item
// whose sender waits for a response. An item nobody waits on goes as ITEM_NOTICE, which has no
// Acknowledge. Each category offers Snooze.
export const itemNotificationCategories = [
  "ITEM_APPROVAL",
  "ITEM_APPROVAL_AUTH",
  "ITEM_QUESTION",
  "ITEM_ACK",
  "ITEM_NOTICE",
] as const;
export const itemNotificationCategorySchema = z.enum(itemNotificationCategories);

// The custom data of a push for one item. The app opens the alert when there is one. Item
// pushes set `mutable-content`, and the Notification Service Extension shows `source`. With
// `openUrl`, the item's first `open` action, a tap marks the message read and opens that page.
// It is absent when the sender waits for a response or the URL would not fit in the push.
export const itemPushDataSchema = z.object({
  itemId: nonEmptyStringSchema,
  mailboxMessageId: nonEmptyStringSchema.optional(),
  alertId: nonEmptyStringSchema.optional(),
  openUrl: webUrlSchema.optional(),
  source: sourceInfoSchema,
});

// The custom data of a summary push for a batch of `today` items, from Cowtail; the app
// opens the inbox. `itemIds` lists the batch, so the app removes the push once none of them
// is live; it is absent when the list would not fit in the push, and the push then stays.
export const itemBatchPushDataSchema = z.object({
  type: z.literal("item_batch"),
  batchId: nonEmptyStringSchema.optional(),
  count: z.number().int().min(2),
  itemIds: z.array(nonEmptyStringSchema).min(2).optional(),
  source: sourceInfoSchema,
});

// The custom data of a background push (`content-available`, no alert) sent a few seconds
// after items stop being live: the app sets `badge` and removes those items' delivered
// notifications. iOS throttles background pushes, so the inbox's `badge` and `liveItemIds`
// stay the guarantee and this push is only the fast path.
export const itemSyncPushDataSchema = z.object({
  type: z.literal("item_sync"),
  badge: z.number().int().nonnegative(),
  itemIds: z.array(nonEmptyStringSchema), // Empty for mailbox-only sync.
  readMessageIds: z.array(nonEmptyStringSchema).optional(),
  readBatchIds: z.array(nonEmptyStringSchema).optional(),
});

export const notificationPreferencesResponseSchema = z.object({
  ok: z.literal(true),
  preferences: notificationPreferencesSchema,
  // The urgency override keys in the order to show them. Optional so a client still decodes
  // a server from before it.
  urgencyOverrideOrder: z.array(itemSourceSchema).optional(),
});

// Fields left out keep their stored value; `quietHours: null` turns quiet hours off.
export const notificationPreferencesUpdateRequestSchema = notificationPreferencesSchema.partial();

export const dailyRoundupPushPayloadSchema = z.object({
  type: z.literal("daily_roundup"),
  roundupFrom: dateOnlyStringSchema,
  roundupTo: dateOnlyStringSchema,
  url: nonEmptyStringSchema,
});

export const roundupTestRequestSchema = z.object({
  userId: nonEmptyStringSchema,
  from: dateOnlyStringSchema.optional(),
  to: dateOnlyStringSchema.optional(),
});

export const roundupTestResultSchema = z.object({
  ok: z.boolean(),
  userId: nonEmptyStringSchema,
  roundupFrom: dateOnlyStringSchema,
  roundupTo: dateOnlyStringSchema,
  title: nonEmptyStringSchema,
  body: nonEmptyStringSchema,
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  results: z.array(jsonObjectSchema),
});

export type Workload = z.infer<typeof workloadSchema>;
export type ServiceNotificationPreference = z.infer<typeof serviceNotificationPreferenceSchema>;
export type MuteDuration = z.infer<typeof muteDurationSchema>;
export type MuteOption = z.infer<typeof muteOptionSchema>;
export type ServiceSort = z.infer<typeof serviceSortSchema>;
export type ServicePreferenceUpdate = z.infer<typeof servicePreferenceUpdateSchema>;
export type QuietHours = z.infer<typeof quietHoursSchema>;
export type UrgencyOverrides = z.infer<typeof urgencyOverridesSchema>;
export type ItemNotificationCategory = z.infer<typeof itemNotificationCategorySchema>;
export type ItemPushData = z.infer<typeof itemPushDataSchema>;
export type ItemBatchPushData = z.infer<typeof itemBatchPushDataSchema>;
export type ItemSyncPushData = z.infer<typeof itemSyncPushDataSchema>;
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;
export type NotificationPreferencesUpdateRequest = z.infer<
  typeof notificationPreferencesUpdateRequestSchema
>;
export type DailyRoundupPushPayload = z.infer<typeof dailyRoundupPushPayloadSchema>;
export type RoundupTestRequest = z.infer<typeof roundupTestRequestSchema>;
export type RoundupTestResult = z.infer<typeof roundupTestResultSchema>;
