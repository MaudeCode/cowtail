import type {
  MuteOption,
  NotificationPreferences,
  ServiceNotificationPreference,
} from "@maudecode/cowtail-protocol";
import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { itemUrgencyValidator, quietHoursValidator } from "./itemValidators";
import { localTimeOn } from "./itemModel";
import { resolveRoundupTimeZone } from "./roundup";
import { sourceBySlug, registeredSourceInfo, sourceInfoValidator } from "./sources";
import { cowtailOwnerUserId } from "./owner";

export async function effectiveUserUrgency(
  ctx: QueryCtx,
  userId: string | undefined,
  item: Pick<Doc<"items">, "source" | "kind" | "urgency">,
) {
  const overrides = userId ? (await preferencesRow(ctx, userId))?.urgencyOverrides : undefined;
  return overrides?.[`${item.source}:${item.kind}`] ?? overrides?.[item.source] ?? item.urgency;
}

const defaults = { notificationsEnabled: true, allowUrgentWhileMuted: true };
type Switches = typeof defaults & { mutedUntil?: number };
type Stored = Switches & { revision?: number };

// A mute past its end reads as notifications on, so every device agrees and nothing is
// replayed. The urgent exception keeps its value for the next mute.
function effectiveSwitches(stored: Stored | null, now: number): Switches {
  const { notificationsEnabled, allowUrgentWhileMuted, mutedUntil }: Stored = stored ?? defaults;
  return notificationsEnabled || (mutedUntil !== undefined && mutedUntil <= now)
    ? { notificationsEnabled: true, allowUrgentWhileMuted }
    : { notificationsEnabled, allowUrgentWhileMuted, mutedUntil };
}

function senderMode(prefs: typeof defaults): ServiceNotificationPreference["mode"] {
  if (prefs.notificationsEnabled) return "all";
  return prefs.allowUrgentWhileMuted ? "urgent_only" : "muted";
}

function senderPreferences(ctx: QueryCtx, userId: string, source: string) {
  return ctx.db
    .query("serviceNotificationPreferences")
    .withIndex("by_user_source", (q) => q.eq("userId", userId).eq("source", source))
    .unique();
}

const HOUR_MS = 60 * 60 * 1000;

// The mute menu's choices with when each would end: an hour from now, the next morning (the
// end of quiet hours when they are set, else 08:00, in the account's time zone), or never.
async function muteOptions(ctx: QueryCtx, userId: string, now: number): Promise<MuteOption[]> {
  const { quietHours } = effectivePreferences(await preferencesRow(ctx, userId));
  const timeZone = quietHours?.timeZone ?? resolveRoundupTimeZone();
  const [hour, minute] = (quietHours?.end ?? "08:00").split(":").map(Number);
  const today = localTimeOn(now, timeZone, 0, hour, minute);
  return [
    { duration: "hour", until: now + HOUR_MS },
    {
      duration: "morning",
      until: today > now ? today : localTimeOn(now, timeZone, 1, hour, minute),
    },
    { duration: "indefinite" },
  ];
}

function senderRow(
  source: Doc<"sources">,
  stored: Stored | null,
  now: number,
  options: MuteOption[],
) {
  const switches = effectiveSwitches(stored, now);
  return {
    ...registeredSourceInfo(source),
    revision: stored?.revision ?? 0,
    ...switches,
    mode: senderMode(switches),
    muteOptions: options,
  };
}

export async function senderMutes(
  ctx: QueryCtx,
  userId: string,
  source: string,
  urgency: Doc<"items">["urgency"],
) {
  const stored = await senderPreferences(ctx, userId, source);
  const mode = senderMode(effectiveSwitches(stored, Date.now()));
  return mode === "muted" || (mode === "urgent_only" && urgency !== "now");
}

const muteDurationValidator = v.union(
  v.literal("hour"),
  v.literal("morning"),
  v.literal("indefinite"),
);
const senderRowValidator = v.object({
  revision: v.number(),
  ...sourceInfoValidator.fields,
  notificationsEnabled: v.boolean(),
  allowUrgentWhileMuted: v.boolean(),
  mutedUntil: v.optional(v.number()),
  mode: v.union(v.literal("all"), v.literal("urgent_only"), v.literal("muted")),
  muteOptions: v.array(
    v.object({ duration: muteDurationValidator, until: v.optional(v.number()) }),
  ),
});

export const listServices = internalQuery({
  args: {
    userId: v.string(),
    cursor: v.optional(v.string()),
    q: v.optional(v.string()),
    mode: v.optional(v.string()),
  },
  returns: v.object({ services: v.array(senderRowValidator), nextCursor: v.optional(v.string()) }),
  handler: async (ctx, { userId, cursor, q, mode }) => {
    const now = Date.now();
    const options = await muteOptions(ctx, userId, now);
    const page = await ctx.db
      .query("sources")
      .withIndex("by_slug")
      .paginate({ numItems: 100, cursor: cursor ?? null });
    const services = await Promise.all(
      page.page.map(async (s) =>
        senderRow(s, await senderPreferences(ctx, userId, s.slug), now, options),
      ),
    );
    return {
      services: services.filter(
        (s) =>
          (!mode || s.mode === mode) &&
          (!q ||
            [s.slug, s.displayName].some((name) => name.toLowerCase().includes(q.toLowerCase()))),
      ),
      nextCursor: page.isDone ? undefined : page.continueCursor,
    };
  },
});

export const updateService = internalMutation({
  args: {
    userId: v.string(),
    source: v.string(),
    field: v.union(v.literal("notificationsEnabled"), v.literal("allowUrgentWhileMuted")),
    enabled: v.boolean(),
    expectedRevision: v.optional(v.number()),
    duration: v.optional(muteDurationValidator),
    // The end an Undo puts back, in place of a duration.
    mutedUntil: v.optional(v.number()),
  },
  returns: v.union(v.null(), v.literal("conflict"), senderRowValidator),
  handler: async (
    ctx,
    { userId, source, field, enabled, expectedRevision, duration, mutedUntil: restored },
  ) => {
    const registered = await sourceBySlug(ctx, source);
    if (!registered) return null;
    const row = await senderPreferences(ctx, userId, source);
    const revision = row?.revision ?? 0;
    if (expectedRevision !== undefined && expectedRevision !== revision) return "conflict" as const;
    const now = Date.now();
    const options = await muteOptions(ctx, userId, now);
    const current = effectiveSwitches(row, now);
    // A write of the main switch replaces any earlier end.
    const mutedUntil =
      field !== "notificationsEnabled"
        ? current.mutedUntil
        : enabled
          ? undefined
          : (restored ??
            options.find((option) => option.duration === (duration ?? "indefinite"))?.until);
    const next = { ...current, [field]: enabled, mutedUntil };
    if (
      next.notificationsEnabled === current.notificationsEnabled &&
      next.allowUrgentWhileMuted === current.allowUrgentWhileMuted &&
      next.mutedUntil === current.mutedUntil
    )
      return senderRow(registered, row, now, options);
    const stored = { ...next, revision: revision + 1 };
    if (row) await ctx.db.patch(row._id, stored);
    else await ctx.db.insert("serviceNotificationPreferences", { userId, source, ...stored });
    return senderRow(registered, stored, now, options);
  },
});

const ROUNDUP_CLAIM_TTL_MS = 15 * 60 * 1000;

// The stored row with every owner setting at its default where the row has none.
export function effectivePreferences(
  row: Doc<"userNotificationPreferences"> | null,
): NotificationPreferences {
  return {
    dailyRoundupEnabled: row?.dailyRoundupEnabled ?? false,
    quietHours: row?.quietHours ?? null,
    urgencyOverrides: row?.urgencyOverrides ?? {},
    requireAuthForApprovals: row?.requireAuthForApprovals ?? false,
  };
}

export async function preferencesRow(ctx: QueryCtx, userId: string) {
  return await ctx.db
    .query("userNotificationPreferences")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

// Whether the owner requires Face ID for approvals, and for runbook scripts that ask to confirm.
export async function approvalsNeedAuth(ctx: QueryCtx) {
  const owner = cowtailOwnerUserId();
  return owner
    ? effectivePreferences(await preferencesRow(ctx, owner)).requireAuthForApprovals
    : false;
}

export const getByUserId = internalQuery({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("userNotificationPreferences")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
  },
});

export const getEffectiveForUser = internalQuery({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await preferencesRow(ctx, args.userId);

    return {
      userId: args.userId,
      ...effectivePreferences(existing),
      lastRoundupKeySent: existing?.lastRoundupKeySent,
      inFlightRoundupKey: existing?.inFlightRoundupKey,
      inFlightRoundupClaimedAt: existing?.inFlightRoundupClaimedAt,
      createdAt: existing?.createdAt,
      updatedAt: existing?.updatedAt,
    };
  },
});

export const listUsersWithDailyRoundupEnabled = internalQuery({
  args: {},
  handler: async (ctx) => {
    const preferences = await ctx.db
      .query("userNotificationPreferences")
      .withIndex("by_dailyRoundupEnabled", (q) => q.eq("dailyRoundupEnabled", true))
      .collect();

    return preferences
      .map((preference) => ({
        userId: preference.userId,
        lastRoundupKeySent: preference.lastRoundupKeySent,
        inFlightRoundupKey: preference.inFlightRoundupKey,
        inFlightRoundupClaimedAt: preference.inFlightRoundupClaimedAt,
      }))
      .sort((left, right) => left.userId.localeCompare(right.userId));
  },
});

// Writes the settings the update names and returns every setting as stored after it.
export const upsertForUser = internalMutation({
  args: {
    userId: v.string(),
    dailyRoundupEnabled: v.optional(v.boolean()),
    quietHours: v.optional(v.union(quietHoursValidator, v.null())),
    urgencyOverrides: v.optional(v.record(v.string(), itemUrgencyValidator)),
    requireAuthForApprovals: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, quietHours, ...update }) => {
    const existing = await preferencesRow(ctx, userId);
    const now = Date.now();
    // `null` clears quiet hours; a field left out keeps what is stored.
    const patch = {
      ...update,
      ...(quietHours === undefined ? {} : { quietHours: quietHours ?? undefined }),
      updatedAt: now,
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("userNotificationPreferences", {
        userId,
        dailyRoundupEnabled: false,
        ...patch,
        createdAt: now,
      });
    }
    return effectivePreferences(await preferencesRow(ctx, userId));
  },
});

export const markLastRoundupKeySent = internalMutation({
  args: {
    userId: v.string(),
    lastRoundupKeySent: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("userNotificationPreferences")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const now = Date.now();

    if (existing) {
      await ctx.db.patch(existing._id, {
        lastRoundupKeySent: args.lastRoundupKeySent,
        inFlightRoundupKey: undefined,
        inFlightRoundupClaimedAt: undefined,
        updatedAt: now,
      });
      return;
    }

    await ctx.db.insert("userNotificationPreferences", {
      userId: args.userId,
      dailyRoundupEnabled: false,
      lastRoundupKeySent: args.lastRoundupKeySent,
      inFlightRoundupKey: undefined,
      inFlightRoundupClaimedAt: undefined,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const claimRoundupKey = internalMutation({
  args: {
    userId: v.string(),
    roundupKey: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("userNotificationPreferences")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const now = Date.now();

    if (!existing || !existing.dailyRoundupEnabled) {
      return { claimed: false };
    }

    if (existing.lastRoundupKeySent === args.roundupKey) {
      return { claimed: false };
    }

    if (
      existing.inFlightRoundupKey &&
      existing.inFlightRoundupKey !== args.roundupKey &&
      existing.inFlightRoundupClaimedAt &&
      now - existing.inFlightRoundupClaimedAt < ROUNDUP_CLAIM_TTL_MS
    ) {
      return { claimed: false };
    }

    if (
      existing.inFlightRoundupKey === args.roundupKey &&
      existing.inFlightRoundupClaimedAt &&
      now - existing.inFlightRoundupClaimedAt < ROUNDUP_CLAIM_TTL_MS
    ) {
      return { claimed: false };
    }

    await ctx.db.patch(existing._id, {
      inFlightRoundupKey: args.roundupKey,
      inFlightRoundupClaimedAt: now,
      updatedAt: now,
    });

    return { claimed: true };
  },
});

export const releaseRoundupKeyClaim = internalMutation({
  args: {
    userId: v.string(),
    roundupKey: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("userNotificationPreferences")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();

    if (!existing || existing.inFlightRoundupKey !== args.roundupKey) {
      return;
    }

    await ctx.db.patch(existing._id, {
      inFlightRoundupKey: undefined,
      inFlightRoundupClaimedAt: undefined,
      updatedAt: Date.now(),
    });
  },
});
