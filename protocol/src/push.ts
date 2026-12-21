import { z } from "zod";

import {
  itemLinkSchema,
  itemStatusSchema,
  messageBriefSchema,
  messageLaneSchema,
} from "./items.ts";
import { workloadSchema } from "./notifications.ts";
import { sourceSlugSchema, sourceInfoSchema } from "./sources.ts";
import { jsonObjectSchema, nonEmptyStringSchema, timestampSchema } from "./shared.ts";

export const pushEnvironmentSchema = z.enum(["development", "production"]);

// A push route takes the app session as `Authorization: Bearer`; without one, the
// Apple `identityToken` names the user.
export const pushRegisterRequestSchema = z.object({
  identityToken: nonEmptyStringSchema.optional(),
  deviceToken: nonEmptyStringSchema,
  platform: nonEmptyStringSchema.optional(),
  environment: pushEnvironmentSchema.optional(),
  deviceName: nonEmptyStringSchema.optional(),
  criticalAlerts: z.boolean().optional(),
});

export const pushRegisterResponseSchema = z.object({
  ok: z.literal(true),
  created: z.boolean(),
  id: nonEmptyStringSchema,
});

export const pushUnregisterRequestSchema = z.object({
  identityToken: nonEmptyStringSchema.optional(),
  deviceToken: nonEmptyStringSchema,
});

export const pushUnregisterResponseSchema = z.object({
  ok: z.literal(true),
  updated: z.boolean(),
});

export const pushSendRequestSchema = z.object({
  source: sourceSlugSchema.optional(),
  priority: z.enum(["normal", "urgent", "critical"]).optional(),
  idempotencyKey: nonEmptyStringSchema.max(500).optional(),
  userId: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  body: nonEmptyStringSchema,
  data: jsonObjectSchema.optional(),
});

// Supplementary Cowtail routing metadata; a producer may use messageId for its own protocol.
export const mailboxPushRoutingSchema = z.object({ mailboxMessageId: nonEmptyStringSchema });

export type MailboxPushRouting = z.infer<typeof mailboxPushRoutingSchema>;

export const mailboxRowSchema = z
  .object({
    id: nonEmptyStringSchema,
    source: sourceInfoSchema,
    title: nonEmptyStringSchema,
    hasTitle: z.boolean(),
    bodyPreview: z.string(),
    receivedAt: timestampSchema,
    receivedDate: z.iso.date().optional(),
    brief: messageBriefSchema.optional(),
    unread: z.boolean(),
    itemId: nonEmptyStringSchema.optional(),
    // The workload the message is about, when its producer named one; a client offers to
    // mute that workload alone.
    workload: workloadSchema.optional(),
    // Present exactly when the message has an item.
    itemStatus: itemStatusSchema.optional(),
  })
  .meta({ id: "MailboxRow" });
// What became of a message's notification, as the server recorded it. A suppressed one says
// why when the server knows: its sender or its workload was muted, it was low urgency
// (`whenever`), a maintenance window held it, or it was handled before it went out.
export const mailboxDeliveryOutcomes = ["sent", "suppressed", "failed", "pending"] as const;
export const mailboxSuppressedReasons = [
  "source_muted",
  "workload_muted",
  "whenever",
  "maintenance",
  "handled",
] as const;
export const mailboxDeliverySchema = z
  .object({
    outcome: z.enum(mailboxDeliveryOutcomes),
    reason: z.enum(mailboxSuppressedReasons).optional(),
  })
  .meta({ id: "MailboxDelivery" });
const mailboxDetailSchema = mailboxRowSchema
  .extend({
    body: z.string(),
    links: z.array(itemLinkSchema),
    data: jsonObjectSchema.optional(),
    delivery: mailboxDeliverySchema,
    earlier: z.array(mailboxRowSchema).max(3).optional(),
  })
  .meta({ id: "MailboxDetail" });
export const mailboxMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: mailboxDetailSchema,
});
// Marks read every unread message received at or before `before`, from `source` alone when
// given. `before` is the newest message the client shows, so one that arrives meanwhile stays
// unread. Search text and the unread filter are not parameters.
export const mailboxReadAllRequestSchema = z
  .strictObject({ source: nonEmptyStringSchema.optional(), before: timestampSchema })
  .meta({ id: "MailboxReadAllRequest" });
export const mailboxPageResponseSchema = z.object({
  // A short, server-ranked reading list from this page. Opening it marks nothing read.
  highlights: z
    .array(
      z.object({
        lane: messageLaneSchema,
        ids: z.array(nonEmptyStringSchema).max(4),
      }),
    )
    .optional(),
  ok: z.literal(true),
  messages: z.array(mailboxRowSchema),
  badge: z.number().int().nonnegative(),
  historyPending: z.boolean(),
  nextCursor: nonEmptyStringSchema.optional(),
  // On a first page, while Mark all as read has something to mark: the request that marks
  // every unread message up to the newest one this page lists, from the filtered sender.
  readAll: mailboxReadAllRequestSchema.optional(),
});
export const mailboxPageQuerySchema = z.object({
  source: nonEmptyStringSchema.optional(),
  unread: z.enum(["true", "false"]).optional(),
  status: itemStatusSchema.optional(),
  q: z.string().max(500).optional(),
  cursor: nonEmptyStringSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const mailboxReadRequestSchema = z
  .strictObject({ read: z.boolean(), muteSenderForHour: z.boolean().optional() })
  .refine((body) => !body.muteSenderForHour || body.read, {
    message: "A sender mute marks the message read",
  });
export const mailboxReadResponseSchema = mailboxMessageResponseSchema.extend({
  badge: z.number().int().nonnegative(),
});
// `badge` is the unread count once the first batch is applied; `changed` counts that batch.
export const mailboxReadAllResponseSchema = z
  .object({
    ok: z.literal(true),
    badge: z.number().int().nonnegative(),
    changed: z.number().int().nonnegative(),
  })
  .meta({ id: "MailboxReadAllResponse" });
export const mailboxBatchQuerySchema = mailboxPageQuerySchema
  .omit({ cursor: true, limit: true, status: true })
  .extend({
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  });
export const mailboxBatchResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(mailboxRowSchema),
  nextOffset: z.number().int().nonnegative().optional(),
});
export type MailboxRow = z.infer<typeof mailboxRowSchema>;
export type MailboxReadAllRequest = z.infer<typeof mailboxReadAllRequestSchema>;
export type MailboxDetail = z.infer<typeof mailboxDetailSchema>;
export type MailboxDelivery = z.infer<typeof mailboxDeliverySchema>;

export const pushTestRequestSchema = z.object({
  userId: nonEmptyStringSchema,
  title: nonEmptyStringSchema.optional(),
  body: nonEmptyStringSchema.optional(),
  data: jsonObjectSchema.optional(),
});

export const pushResultSchema = z.object({
  messageId: nonEmptyStringSchema.optional(),
  ok: z.boolean(),
  userId: nonEmptyStringSchema,
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative().default(0),
  results: z.array(jsonObjectSchema),
});
export type PushRegisterRequest = z.infer<typeof pushRegisterRequestSchema>;
export type PushEnvironment = z.infer<typeof pushEnvironmentSchema>;
export type PushRegisterResponse = z.infer<typeof pushRegisterResponseSchema>;
export type PushUnregisterRequest = z.infer<typeof pushUnregisterRequestSchema>;
export type PushUnregisterResponse = z.infer<typeof pushUnregisterResponseSchema>;
export type PushSendRequest = z.infer<typeof pushSendRequestSchema>;
export type PushTestRequest = z.infer<typeof pushTestRequestSchema>;
export type PushResult = z.infer<typeof pushResultSchema>;
