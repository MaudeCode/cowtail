import {
  SERVICE_COUNT_WINDOW_DAYS,
  type MuteOption,
  type NotificationPreferences,
  type ServiceNotificationPreference,
} from "@maudecode/cowtail-protocol";
import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { itemUrgencyValidator, quietHoursValidator } from "./itemValidators";
import { localTimeOn } from "./itemModel";
import { resolveRoundupTimeZone } from "./roundup";
import { sourceBySlug, registeredSourceInfo, sourceInfoValidator } from "./sources";
import { cowtailOwnerUserId } from "./owner";
import { parseWorkloadKey, WORKLOAD_SOURCE, type WorkloadName } from "./workloads";

// Specific rules win, including an explicit downgrade from a sender-requested critical alert.
export async function effectiveDelivery(
  ctx: QueryCtx,
  userId: string | undefined,
  item: Pick<Doc<"items">, "source" | "kind" | "urgency" | "critical">,
) {
  const prefs = userId ? await preferencesRow(ctx, userId) : null;
  const overrides = prefs?.urgencyOverrides;
  const specific = `${item.source}:${item.kind}`;
  const rule = overrides && [specific, item.source].find((key) => Object.hasOwn(overrides, key));
  const urgency = rule && overrides ? overrides[rule] : item.urgency;
  const critical =
    urgency === "now" && (rule ? prefs?.criticalOverrides?.includes(rule) : item.critical);
  return { urgency, critical: critical || undefined };
}

const defaults = { notificationsEnabled: true, allowUrgentWhileMuted: true, alertOnce: true };
type Switches = typeof defaults & { mutedUntil?: number };
type Stored = Pick<Switches, "notificationsEnabled" | "allowUrgentWhileMuted" | "mutedUntil"> & {
  repeatUrgent?: boolean;
  revision?: number;
  // Workload keys (`workloads.ts`) muted inside the service.
  mutedWorkloads?: string[];
};

// A mute past its end reads as notifications on, so every device agrees and nothing is
// replayed. The urgent exception keeps its value for the next mute.
function effectiveSwitches(stored: Stored | null, now: number): Switches {
  const notificationsEnabled = stored?.notificationsEnabled ?? defaults.notificationsEnabled;
  const allowUrgentWhileMuted = stored?.allowUrgentWhileMuted ?? defaults.allowUrgentWhileMuted;
  const alertOnce = stored?.repeatUrgent === undefined ? defaults.alertOnce : !stored.repeatUrgent;
  const mutedUntil = stored?.mutedUntil;
  return notificationsEnabled || (mutedUntil !== undefined && mutedUntil <= now)
    ? { notificationsEnabled: true, allowUrgentWhileMuted, alertOnce }
    : { notificationsEnabled, allowUrgentWhileMuted, alertOnce, mutedUntil };
}

function senderMode(
  prefs: Pick<Switches, "notificationsEnabled" | "allowUrgentWhileMuted">,
): ServiceNotificationPreference["mode"] {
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

type ServiceCounts = { notifications: number; resends: number };

// A receipt that does not parse, from before receipts were checked, reached no device we know of.
function sentCount(receipt: string) {
  try {
    return Number(JSON.parse(receipt)?.sent) || 0;
  } catch {
    return 0;
  }
}

/**
 * The visible pushes that reached a device since `since`, by service, read from the delivery
 * records: a direct send's receipt and an item's `pushed` decision. A push counts once however
 * many devices took it, and a batch once for each source in it. Suppressed and failed sends
 * reached no device; test pushes and background syncs leave no record.
 */
async function serviceCounts(ctx: QueryCtx, userId: string, since: number) {
  const counts = new Map<string, ServiceCounts>();
  const add = (source: string, resend: boolean) => {
    const count = counts.get(source) ?? { notifications: 0, resends: 0 };
    count.notifications += 1;
    if (resend) count.resends += 1;
    counts.set(source, count);
  };
  const messages = await ctx.db
    .query("mailboxMessages")
    .withIndex("by_recipient_received", (q) => q.eq("userId", userId).gte("receivedAt", since))
    .collect();
  const counted = new Set<string>();
  for (const message of messages) {
    if (message.itemId || !message.deliveryResultJson) continue;
    if ((message.quietSent ?? sentCount(message.deliveryResultJson)) <= 0) continue;
    if (message.quietBatchId) {
      const key = `${message.quietBatchId}:${message.source}`;
      if (counted.has(key)) continue;
      counted.add(key);
    }
    add(message.source, false);
  }
  // Items push only to the owner.
  if (userId !== cowtailOwnerUserId()) return counts;
  // ponytail: reads a week of decisions per request; keep a rollup if that outgrows a query.
  const events = await ctx.db
    .query("itemEvents")
    .withIndex("by_type_at", (q) => q.eq("type", "notified").gte("at", since))
    .collect();
  const itemSources = new Map<Id<"items">, string | undefined>();
  for (const { itemId, payload } of events) {
    if (!itemId || payload.decision !== "pushed" || !(Number(payload.sent) > 0)) continue;
    if (!itemSources.has(itemId)) itemSources.set(itemId, (await ctx.db.get(itemId))?.source);
    const source = itemSources.get(itemId);
    if (!source) continue;
    if (payload.batchId !== undefined) {
      const key = `${payload.batchId}:${source}`;
      if (counted.has(key)) continue;
      counted.add(key);
    }
    add(source, payload.trigger === "resend");
  }
  return counts;
}

const countWindowStart = () => Date.now() - SERVICE_COUNT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function senderRow(
  source: Doc<"sources">,
  stored: Stored | null,
  now: number,
  options: MuteOption[],
  counts: ServiceCounts | undefined,
) {
  const switches = effectiveSwitches(stored, now);
  const resendCount = counts?.resends ?? 0;
  const mutedWorkloads = (stored?.mutedWorkloads ?? [])
    .map(parseWorkloadKey)
    .filter((workload): workload is WorkloadName => workload !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((workload) => ({ ...workload, notificationsEnabled: false }));
  return {
    ...registeredSourceInfo(source),
    revision: stored?.revision ?? 0,
    ...switches,
    alertOnceOffered: true,
    mode: senderMode(switches),
    notificationCount: counts?.notifications ?? 0,
    resendCount,
    muteOptions: options,
    // Only a service whose messages can name a workload carries the list.
    ...(source.slug === WORKLOAD_SOURCE ? { mutedWorkloads } : {}),
  };
}

/**
 * Why the owner's settings keep this push quiet, if they do. The service's own mute decides
 * first; a workload muted inside the service then silences that workload alone.
 */
export async function senderMutes(
  ctx: QueryCtx,
  userId: string,
  source: string,
  urgency: Doc<"items">["urgency"],
  workloadKey?: string,
) {
  const stored = await senderPreferences(ctx, userId, source);
  const mode = senderMode(effectiveSwitches(stored, Date.now()));
  if (mode === "muted" || (mode === "urgent_only" && urgency !== "now")) return "source_muted";
  if (workloadKey && stored?.mutedWorkloads?.includes(workloadKey)) return "workload_muted";
  return undefined;
}

export const workloadValidator = v.object({
  key: v.string(),
  name: v.string(),
  notificationsEnabled: v.boolean(),
});

/** The workload with whether the owner left it unmuted inside its service. */
export async function workloadState(ctx: QueryCtx, userId: string, workload: WorkloadName) {
  const muted = (await senderPreferences(ctx, userId, WORKLOAD_SOURCE))?.mutedWorkloads ?? [];
  return { ...workload, notificationsEnabled: !muted.includes(workload.key) };
}

const muteDurationValidator = v.union(
  v.literal("hour"),
  v.literal("morning"),
  v.literal("indefinite"),
);
/** Whether the owner limited this service to one alert, with no re-sends. */
export async function senderAlertsOnce(ctx: QueryCtx, userId: string, source: string) {
  return effectiveSwitches(await senderPreferences(ctx, userId, source), Date.now()).alertOnce;
}

const senderRowValidator = v.object({
  revision: v.number(),
  ...sourceInfoValidator.fields,
  notificationsEnabled: v.boolean(),
  allowUrgentWhileMuted: v.boolean(),
  alertOnce: v.boolean(),
  alertOnceOffered: v.boolean(),
  mutedUntil: v.optional(v.number()),
  mode: v.union(v.literal("all"), v.literal("urgent_only"), v.literal("muted")),
  notificationCount: v.number(),
  resendCount: v.number(),
  muteOptions: v.array(
    v.object({ duration: muteDurationValidator, until: v.optional(v.number()) }),
  ),
  mutedWorkloads: v.optional(v.array(workloadValidator)),
});
const senderFieldValidator = v.union(
  v.literal("notificationsEnabled"),
  v.literal("allowUrgentWhileMuted"),
  v.literal("alertOnce"),
);

export const listServices = internalQuery({
  args: {
    userId: v.string(),
    cursor: v.optional(v.string()),
    q: v.optional(v.string()),
    mode: v.optional(v.string()),
    sort: v.optional(v.union(v.literal("name"), v.literal("notifications"))),
  },
  returns: v.object({ services: v.array(senderRowValidator), nextCursor: v.optional(v.string()) }),
  handler: async (ctx, { userId, cursor, q, mode, sort }) => {
    const now = Date.now();
    const options = await muteOptions(ctx, userId, now);
    const counts = await serviceCounts(ctx, userId, countWindowStart());
    const sources = ctx.db.query("sources").withIndex("by_slug");
    // ponytail: the notifications order reads every source into one page; fine for a
    // household's services, paginate a stored count if they number in the thousands.
    const page =
      sort === "notifications"
        ? { page: await sources.collect(), isDone: true, continueCursor: "" }
        : await sources.paginate({ numItems: 100, cursor: cursor ?? null });
    const services = await Promise.all(
      page.page.map(async (s) =>
        senderRow(
          s,
          await senderPreferences(ctx, userId, s.slug),
          now,
          options,
          counts.get(s.slug),
        ),
      ),
    );
    // A stable sort, so services that sent as many stay in name order.
    if (sort === "notifications")
      services.sort((a, b) => b.notificationCount - a.notificationCount);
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

async function saveSwitches(
  ctx: MutationCtx,
  userId: string,
  source: string,
  row: Doc<"serviceNotificationPreferences"> | null,
  next: Switches,
) {
  const stored = {
    ...next,
    repeatUrgent: !next.alertOnce,
    mutedWorkloads: row?.mutedWorkloads,
    revision: (row?.revision ?? 0) + 1,
  };
  if (row) await ctx.db.patch(row._id, stored);
  else await ctx.db.insert("serviceNotificationPreferences", { userId, source, ...stored });
  return stored;
}

// This is in the same transaction as the read. Never turn a longer or indefinite
// mute into an hour, or change the owner's exception for urgent alerts.
export async function muteMessageSender(ctx: MutationCtx, userId: string, source: string) {
  const row = await senderPreferences(ctx, userId, source);
  const now = Date.now();
  const current = effectiveSwitches(row, now);
  const until = now + HOUR_MS;
  if (
    !current.notificationsEnabled &&
    (current.mutedUntil === undefined || current.mutedUntil >= until)
  )
    return;
  await saveSwitches(ctx, userId, source, row, {
    ...current,
    notificationsEnabled: false,
    mutedUntil: until,
  });
}

// With `workload`, the switch is that workload's notifications inside the service.
export const updateService = internalMutation({
  args: {
    userId: v.string(),
    source: v.string(),
    field: senderFieldValidator,
    enabled: v.boolean(),
    workload: v.optional(v.string()),
    expectedRevision: v.optional(v.number()),
    duration: v.optional(muteDurationValidator),
    // The end an Undo puts back, in place of a duration.
    mutedUntil: v.optional(v.number()),
  },
  returns: v.union(v.null(), v.literal("conflict"), v.literal("invalid"), senderRowValidator),
  handler: async (
    ctx,
    { userId, source, field, enabled, workload, expectedRevision, duration, mutedUntil: restored },
  ) => {
    const registered = await sourceBySlug(ctx, source);
    if (!registered) return null;
    if (
      workload !== undefined &&
      (source !== WORKLOAD_SOURCE ||
        field !== "notificationsEnabled" ||
        !parseWorkloadKey(workload))
    )
      return "invalid" as const;
    const row = await senderPreferences(ctx, userId, source);
    const revision = row?.revision ?? 0;
    if (expectedRevision !== undefined && expectedRevision !== revision) return "conflict" as const;
    const counts = (await serviceCounts(ctx, userId, countWindowStart())).get(source);
    const now = Date.now();
    const options = await muteOptions(ctx, userId, now);
    const current = effectiveSwitches(row, now);
    if (workload !== undefined) {
      const muted = row?.mutedWorkloads ?? [];
      if (muted.includes(workload) !== enabled)
        return senderRow(registered, row, now, options, counts);
      const change = {
        mutedWorkloads: enabled ? muted.filter((key) => key !== workload) : [...muted, workload],
        revision: revision + 1,
      };
      if (row) await ctx.db.patch(row._id, change);
      else
        await ctx.db.insert("serviceNotificationPreferences", {
          userId,
          source,
          ...current,
          ...change,
        });
      return senderRow(registered, { ...(row ?? current), ...change }, now, options, counts);
    }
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
      next.alertOnce === current.alertOnce &&
      next.mutedUntil === current.mutedUntil
    )
      return senderRow(registered, row, now, options, counts);
    const stored = await saveSwitches(ctx, userId, source, row, next);
    return senderRow(registered, stored, now, options, counts);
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
    ...(row?.criticalOverrides?.length ? { criticalOverrides: row.criticalOverrides } : {}),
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
    criticalOverrides: v.optional(v.array(v.string())),
    requireAuthForApprovals: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, quietHours, ...update }) => {
    const existing = await preferencesRow(ctx, userId);
    const now = Date.now();
    // `null` clears quiet hours; a field left out keeps what is stored.
    const priorities = update.urgencyOverrides ?? existing?.urgencyOverrides ?? {};
    const critical = update.criticalOverrides ?? existing?.criticalOverrides ?? [];
    const patch = {
      ...update,
      criticalOverrides: [...new Set(critical)].filter((key) => priorities[key] === "now"),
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
