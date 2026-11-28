import { z } from "zod";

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

export const mailboxMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: z.object({
    id: nonEmptyStringSchema,
    source: sourceInfoSchema,
    title: nonEmptyStringSchema,
    body: nonEmptyStringSchema,
    receivedAt: timestampSchema,
    data: jsonObjectSchema.optional(),
  }),
});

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
