import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";

import { evaluateSessionByIdValidation } from "./authSessions";
import { holdDirect } from "./itemDelivery";
import { saveMessage, accountFor } from "./mailbox";
import { effectiveDelivery, senderMutes } from "./notificationPreferences";
import { registeredSourceInfo, sourceBySlug, sourceInfoValidator } from "./sources";

export const acceptDirectSend = internalMutation({
  args: {
    userId: v.string(),
    source: v.optional(v.string()),
    priority: v.optional(v.union(v.literal("normal"), v.literal("urgent"), v.literal("critical"))),
    title: v.string(),
    body: v.string(),
    dataJson: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
  },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("mailboxMessages"),
      created: v.boolean(),
      badge: v.optional(v.number()),
      urgent: v.boolean(),
      critical: v.optional(v.boolean()),
      receipt: v.optional(v.string()),
      source: sourceInfoValidator,
    }),
  ),
  handler: async (ctx, args) => {
    const slug = args.source ?? "manual";
    const registered = await sourceBySlug(ctx, slug);
    const source = registered ? registeredSourceInfo(registered) : { slug, displayName: slug };
    if (args.idempotencyKey !== undefined) {
      const existing = await ctx.db
        .query("mailboxMessages")
        .withIndex("by_recipient_source_key", (q) =>
          q.eq("userId", args.userId).eq("source", slug).eq("idempotencyKey", args.idempotencyKey),
        )
        .unique();
      if (existing) {
        return {
          id: existing._id,
          source,
          badge: undefined,
          urgent: existing.effectiveUrgency === "now",
          created: false,
          receipt: existing.deliveryResultJson,
        };
      }
    }
    if (registered?.enabled === false || (args.source && !registered)) return null;
    const { priority, ...message } = args;
    const { urgency, critical } = await effectiveDelivery(ctx, args.userId, {
      source: slug,
      kind: "fyi",
      urgency: priority === "urgent" || priority === "critical" ? "now" : "today",
      critical: priority === "critical",
    });
    // A direct message names no workload, so only the service's own mute applies.
    const suppressedReason = (await senderMutes(ctx, args.userId, slug, urgency))
      ? "source_muted"
      : urgency === "whenever"
        ? "whenever"
        : undefined;
    const id = await saveMessage(ctx, {
      ...message,
      source: slug,
      effectiveUrgency: urgency,
      suppressedReason,
    });
    const account = await accountFor(ctx, args.userId);
    const result = {
      id,
      source,
      created: true,
      urgent: urgency === "now",
      critical,
      badge: account?.active ? account.unread : undefined,
    };
    const held =
      !suppressedReason && urgency === "today" && (await holdDirect(ctx, args.userId, id));
    if (!suppressedReason && !held) return { ...result, receipt: undefined };
    const receipt = JSON.stringify({
      ok: true,
      userId: args.userId,
      messageId: id,
      sent: 0,
      failed: 0,
      skipped: 0,
      results: [],
    });
    await ctx.db.patch(id, {
      deliveryResultJson: receipt,
      finishedAt: held ? undefined : Date.now(),
    });
    return { ...result, receipt };
  },
});

export const finishDirectSend = internalMutation({
  args: { id: v.id("mailboxMessages"), receipt: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, receipt }) => {
    await ctx.db.patch(id, { deliveryResultJson: receipt, finishedAt: Date.now() });
    return null;
  },
});

async function getDeviceRegistrationByToken(ctx: MutationCtx | QueryCtx, deviceToken: string) {
  return await ctx.db
    .query("deviceRegistrations")
    .withIndex("by_deviceToken", (q) => q.eq("deviceToken", deviceToken))
    .unique();
}

async function disableDeviceRegistrationForUser(
  ctx: MutationCtx,
  args: { userId: string; deviceToken: string },
) {
  const existing = await getDeviceRegistrationByToken(ctx, args.deviceToken);

  if (!existing || existing.userId !== args.userId) {
    return { ok: true, updated: false };
  }

  await ctx.db.patch(existing._id, {
    enabled: false,
    updatedAt: Date.now(),
  });

  return { ok: true, updated: true };
}

// A device a session registered gets pushes only while that session is live, so revoking a
// stolen session, or its expiry, ends what that device receives.
async function listEnabledDevices(ctx: MutationCtx | QueryCtx, userId: string) {
  const devices = await ctx.db
    .query("deviceRegistrations")
    .withIndex("by_userId_enabled", (q) => q.eq("userId", userId).eq("enabled", true))
    .collect();
  const now = Date.now();
  const live = [];
  for (const device of devices) {
    if (
      device.sessionId &&
      !evaluateSessionByIdValidation(await ctx.db.get(device.sessionId), now).ok
    ) {
      continue;
    }
    live.push(device);
  }
  return live;
}

async function listCurrentUsersSummary(ctx: QueryCtx) {
  const registrations = await ctx.db
    .query("deviceRegistrations")
    .withIndex("by_enabled", (q) => q.eq("enabled", true))
    .collect();

  const enabledDeviceCounts = new Map<string, number>();

  for (const registration of registrations) {
    enabledDeviceCounts.set(
      registration.userId,
      (enabledDeviceCounts.get(registration.userId) ?? 0) + 1,
    );
  }

  return Array.from(enabledDeviceCounts.entries())
    .map(([userId, enabledDeviceCount]) => ({
      userId,
      enabledDeviceCount,
    }))
    .sort((left, right) => left.userId.localeCompare(right.userId));
}

export const upsertDeviceRegistration = internalMutation({
  args: {
    userId: v.string(),
    deviceToken: v.string(),
    platform: v.string(),
    environment: v.string(),
    enabled: v.boolean(),
    deviceName: v.optional(v.string()),
    criticalAlerts: v.optional(v.boolean()),
    sessionId: v.optional(v.id("authSessions")),
    lastSeenAt: v.number(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await getDeviceRegistrationByToken(ctx, args.deviceToken);

    const document = {
      ...args,
      // Re-registering rebinds the device: an Apple identity token leaves it bound to no session.
      sessionId: args.sessionId,
      criticalAlerts: args.criticalAlerts === true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) {
      await ctx.db.patch(existing._id, document);
      return { id: existing._id, created: false };
    }

    const id = await ctx.db.insert("deviceRegistrations", document);
    return { id, created: true };
  },
});

export const disableDeviceRegistrationByToken = internalMutation({
  args: {
    userId: v.string(),
    deviceToken: v.string(),
  },
  handler: async (ctx, args) => {
    return await disableDeviceRegistrationForUser(ctx, args);
  },
});

export const listEnabledDevicesForUser = internalQuery({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    return await listEnabledDevices(ctx, args.userId);
  },
});

export const listCurrentUsers = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await listCurrentUsersSummary(ctx);
  },
});

export const listEnabledDevicesForUserInternal = internalQuery({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    return await listEnabledDevices(ctx, args.userId);
  },
});
