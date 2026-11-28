import { z } from "zod";

import { itemLinkSchema } from "./items.ts";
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
  priority: z.enum(["normal", "urgent"]).optional(),
  idempotencyKey: nonEmptyStringSchema.max(500).optional(),
  userId: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  body: nonEmptyStringSchema,
  data: jsonObjectSchema.optional(),
});

// Supplementary Cowtail routing metadata; a producer may use messageId for its own protocol.
export const mailboxPushRoutingSchema = z.object({ mailboxMessageId: nonEmptyStringSchema });

export const mailboxRowSchema = z
  .object({
    id: nonEmptyStringSchema,
    source: sourceInfoSchema,
    title: nonEmptyStringSchema,
    hasTitle: z.boolean(),
    bodyPreview: z.string(),
    receivedAt: timestampSchema,
    unread: z.boolean(),
    itemId: nonEmptyStringSchema.optional(),
  })
  .meta({ id: "MailboxRow" });
const mailboxDetailSchema = mailboxRowSchema
  .extend({
    body: z.string(),
    links: z.array(itemLinkSchema),
    data: jsonObjectSchema.optional(),
  })
  .meta({ id: "MailboxDetail" });
export const mailboxMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: mailboxDetailSchema,
});
export const mailboxPageResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(mailboxRowSchema),
  badge: z.number().int().nonnegative(),
  historyPending: z.boolean(),
  nextCursor: nonEmptyStringSchema.optional(),
});
export const mailboxPageQuerySchema = z.object({
  source: nonEmptyStringSchema.optional(),
  unread: z.enum(["true", "false"]).optional(),
  q: z.string().max(500).optional(),
  cursor: nonEmptyStringSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const mailboxReadRequestSchema = z.strictObject({ read: z.boolean() });
export const mailboxReadResponseSchema = mailboxMessageResponseSchema.extend({
  badge: z.number().int().nonnegative(),
});
export const mailboxBatchQuerySchema = mailboxPageQuerySchema
  .omit({ cursor: true, limit: true })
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
export type MailboxDetail = z.infer<typeof mailboxDetailSchema>;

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
