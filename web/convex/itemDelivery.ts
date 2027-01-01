import { mailboxNotificationCategory, mailboxBatchCategory } from "@maudecode/cowtail-protocol";
import type {
  ItemBatchPushData,
  MailboxPushRouting,
  ItemNotificationCategory,
  ItemPushData,
  ItemSyncPushData,
  ItemUrgency,
  QuietHours,
  SourceInfo,
} from "@maudecode/cowtail-protocol";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { directPush, type ApnsDelivery, type ApsExtras } from "./apns";
import { appendItemEvent, ownerBadgeCount, type ItemDeliveryReason } from "./items";
import { awaitsResponse, itemIsLive, itemTitle, itemStandingOf, messageBrief } from "./itemModel";
import { coveringWindow } from "./maintenance";
import {
  effectivePreferences,
  preferencesRow,
  senderAlertsOnce,
  senderMutes,
} from "./notificationPreferences";
import { cowtailOwnerUserId } from "./owner";
import { sendPushToUser } from "./pushDelivery";
import { accountFor, pendingItemBatches, saveItemMessage } from "./mailbox";
import { itemWorkload } from "./workloads";
import { sourceInfo } from "./sources";

export const RESEND_INTERVAL_MS = 10 * 60_000;
export const MAX_RESENDS = 3;
export const TODAY_BATCH_WINDOW_MS = 5 * 60_000;

// --- Payloads -----------------------------------------------------------------------

const interruptionLevels = {
  now: "time-sensitive",
  today: "active",
  whenever: "passive",
} as const satisfies Record<ItemUrgency, ApsExtras["interruptionLevel"]>;

// Every category offers Snooze. Only an item whose sender waits for a response offers
// Acknowledge, and only a question its producer takes a reply to gets Reply.
export function itemCategory(
  item: Pick<PushItem, "kind" | "actions" | "replyTo" | "approvalNeedsAuth">,
): ItemNotificationCategory {
  if (!awaitsResponse(item)) return "ITEM_NOTICE";
  if (item.kind === "approval") {
    return item.approvalNeedsAuth ? "ITEM_APPROVAL_AUTH" : "ITEM_APPROVAL";
  }
  if (item.kind === "question" && item.actions.some((action) => action.type === "reply")) {
    return "ITEM_QUESTION";
  }
  return "ITEM_ACK";
}

export type Push = {
  title: string;
  body: string;
  data: ItemPushData | ItemBatchPushData | (MailboxPushRouting & { source: SourceInfo });
  aps: ApsExtras;
};

type PushItem = Pick<
  Doc<"items">,
  | "_id"
  | "kind"
  | "urgency"
  | "critical"
  | "title"
  | "body"
  | "dedupeKey"
  | "alertId"
  | "message"
  | "mailboxId"
  | "actions"
  | "replyTo"
> & {
  sourceInfo: SourceInfo;
  approvalNeedsAuth?: boolean;
  incidentId?: Id<"incidents">;
  incidentTitle?: string;
};

// The owner's setting decides the approval category, so every device protects it alike.
async function pushItem(ctx: QueryCtx, item: Doc<"items">): Promise<PushItem> {
  const owner = cowtailOwnerUserId();
  const approvalNeedsAuth = owner
    ? effectivePreferences(await preferencesRow(ctx, owner)).requireAuthForApprovals
    : false;
  const brief = messageBrief(item, await itemStandingOf(ctx, item));
  const incident = item.incidentId && (await ctx.db.get(item.incidentId));
  const summary =
    brief.kind === "deployment"
      ? [brief.summary, item.body].filter(Boolean).join(" · ")
      : brief.kind === "alert" && item.latestUpdate
        ? brief.summary
        : item.body;
  return {
    ...item,
    title: itemTitle(item),
    body: summary,
    incidentTitle: incident?.title,
    sourceInfo: await sourceInfo(ctx, item.source),
    approvalNeedsAuth,
  };
}

// APNs refuses a payload over 4 KB. These budgets, in JSON-encoded UTF-8 bytes, keep the
// longest item a producer may send inside it with room for the rest of the payload.
const TITLE_BYTES = 400;
const BODY_BYTES = 2000;
const THREAD_BYTES = 400;
// A longer URL is left out, never cut.
const OPEN_URL_BYTES = 500;
// A batch lists its item ids only while they fit beside its body.
const BATCH_IDS_BYTES = 1500;

const encoder = new TextEncoder();
const jsonBytes = (text: string) => encoder.encode(JSON.stringify(text)).length - 2;

/** The text cut to fit `maxBytes` once JSON-encoded, ending in an ellipsis when cut. */
function fit(text: string, maxBytes: number) {
  if (jsonBytes(text) <= maxBytes) return text;
  let kept = "";
  let used = jsonBytes("…");
  for (const char of text) {
    used += jsonBytes(char);
    if (used > maxBytes) break;
    kept += char;
  }
  return `${kept}…`;
}

function notificationThread(item: PushItem) {
  if (item.incidentId) return fit(`incident:${item.incidentId}`, THREAD_BYTES);
  if (item.message) return `source:${item.sourceInfo.slug}`;
  return fit(item.dedupeKey ?? String(item._id), THREAD_BYTES);
}

export function itemPush(item: PushItem, badge: number): Push {
  const data: ItemPushData = { itemId: String(item._id), source: item.sourceInfo };
  if (item.mailboxId) data.mailboxMessageId = String(item.mailboxId);
  if (item.alertId) data.alertId = String(item.alertId);
  const open = item.actions.find((action) => action.type === "open");
  if (open && !awaitsResponse(item) && jsonBytes(open.url) <= OPEN_URL_BYTES)
    data.openUrl = open.url;
  return {
    title: fit(item.title, TITLE_BYTES),
    body: fit(item.body, BODY_BYTES),
    data,
    aps: {
      mutableContent: 1,
      interruptionLevel:
        item.critical && item.urgency === "now" ? "critical" : interruptionLevels[item.urgency],
      threadId: notificationThread(item),
      badge,
      category: item.message ? mailboxNotificationCategory : itemCategory(item),
    },
  };
}

// One item keeps its own push; more become one summary from Cowtail.
export function batchPush(
  items: PushItem[],
  badge: number,
  cowtail: SourceInfo,
  batchId?: string,
): Push {
  if (items.length === 1) return itemPush(items[0], badge);
  const incident =
    items[0].incidentId && items.every((item) => item.incidentId === items[0].incidentId)
      ? items[0].incidentTitle
      : undefined;
  const push = summaryPush(
    items.slice(0, 2),
    items.length,
    badge,
    cowtail,
    batchId,
    items.map((item) => String(item._id)),
  );
  if (incident) {
    push.aps.threadId = notificationThread(items[0]);
    push.title = fit(`${items.length} alerts · ${incident}`, TITLE_BYTES);
    push.body = fit([...new Set(items.map((item) => item.title))].slice(0, 3).join(" · "), 720);
  }
  return push;
}

function summaryPush(
  previews: { title: string; body: string; sourceInfo: SourceInfo }[],
  count: number,
  badge: number,
  cowtail: SourceInfo,
  batchId?: string,
  itemIds?: string[],
): Push {
  // Give each sender one line and its own budget. A long first title cannot
  // crowd out the second alert, and untitled messages show their actual text.
  const shown = previews.map(({ title, body, sourceInfo }) => {
    const name = sourceInfo.displayName;
    const summary = title === name || !title.trim() ? body : title;
    return fit([name, summary].filter(Boolean).join(" · ").replace(/\s+/g, " ").trim(), 240);
  });
  const more = count - shown.length;
  if (more > 0) shown.push(`+${more} more`);
  const data: ItemBatchPushData = {
    type: "item_batch",
    count,
    source: cowtail,
    ...(batchId ? { batchId } : {}),
  };
  if (itemIds && encoder.encode(JSON.stringify(itemIds)).length <= BATCH_IDS_BYTES)
    data.itemIds = itemIds;
  return {
    title: `${count} new ${itemIds ? "items" : "messages"}`,
    body: shown.join("\n"),
    data,
    aps: {
      mutableContent: 1,
      interruptionLevel: "active",
      badge,
      category: mailboxBatchCategory,
    },
  };
}

// A background push only the app reads; Apple takes it at priority 5.
export function itemSyncPush(itemIds: string[], badge: number) {
  const data: ItemSyncPushData = { type: "item_sync", badge, itemIds };
  return { data, pushType: "background", priority: 5 } satisfies ApnsDelivery & {
    data: ItemSyncPushData;
  };
}

// One sync lists item ids up to this many bytes, well inside APNs' 4 KB; more go in further
// pushes. A batch's ids, at most BATCH_IDS_BYTES, always fit in one.
const SYNC_IDS_BYTES = 3000;

/** The handled items as pushes that fit APNs, each group (an item, or a batch) in one push. */
export function itemSyncPushes(groups: string[][], badge: number) {
  const pushes: string[][] = [];
  let current: string[] = [];
  for (const group of groups) {
    const joined = [...current, ...group];
    if (current.length > 0 && encoder.encode(JSON.stringify(joined)).length > SYNC_IDS_BYTES) {
      pushes.push(current);
      current = [...group];
    } else {
      current = joined;
    }
  }
  if (current.length > 0) pushes.push(current);
  return pushes.map((itemIds) => itemSyncPush(itemIds, badge));
}

// --- Quiet hours --------------------------------------------------------------------

function clockMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

/** When `now` falls inside the quiet hours, the time they end; otherwise undefined. */
// ponytail: a DST change inside the window moves its end by the shift; fine for quiet hours.
export function quietHoursEndAt(now: number, quietHours: QuietHours): number | undefined {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: quietHours.timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = part("hour") * 60 + part("minute");
  const start = clockMinutes(quietHours.start);
  const end = clockMinutes(quietHours.end);
  const inside = start < end ? local >= start && local < end : local >= start || local < end;
  if (!inside) return undefined;
  const startOfMinute = now - part("second") * 1000 - (now % 1000);
  return startOfMinute + ((end - local + 1440) % 1440) * 60_000;
}

// --- Decisions ----------------------------------------------------------------------

const deliveryReasonValidator = v.union(
  v.literal("created"),
  v.literal("urgency_raised"),
  v.literal("reopened"),
  v.literal("resend"),
  v.literal("reminder"),
);

// A re-send carries when its chain's first push went out.
type DeliverItemArgs = {
  itemId: Id<"items">;
  reason: ItemDeliveryReason;
  attempt?: number;
  chainStartedAt?: number;
};
const deliverItemRef = makeFunctionReference<"action", DeliverItemArgs>("itemDelivery:deliverItem");
const flushBatchRef = makeFunctionReference<"action", { batchId: Id<"itemPushBatches"> }>(
  "itemDelivery:flushBatch",
);

type Planned = {
  userId: string;
  push: Push;
  itemIds: Id<"items">[];
  directIds?: Id<"mailboxMessages">[];
} | null;
const planDeliveryRef = makeFunctionReference<
  "mutation",
  {
    itemId: Id<"items">;
    reason: ItemDeliveryReason;
    attempt: number;
    chainStartedAt?: number;
    now: number;
  },
  Planned
>("itemDelivery:planDelivery");
const planBatchRef = makeFunctionReference<
  "mutation",
  { batchId: Id<"itemPushBatches">; now: number },
  Planned
>("itemDelivery:planBatch");
const planItemSyncRef = makeFunctionReference<
  "mutation",
  { syncId: Id<"itemSyncPushes">; now: number },
  { userId: string; pushes: ReturnType<typeof itemSyncPush>[] } | null
>("itemDelivery:planItemSync");
const recordPushRef = makeFunctionReference<
  "mutation",
  {
    itemIds: Id<"items">[];
    directIds?: Id<"mailboxMessages">[];
    payload: Record<string, unknown>;
    now: number;
  }
>("itemDelivery:recordPush");

function recordDecision(
  ctx: MutationCtx,
  itemId: Id<"items">,
  now: number,
  payload: Record<string, unknown>,
) {
  return appendItemEvent(ctx, itemId, "notified", "cowtail", now, payload);
}

async function joinTodayBatch(ctx: MutationCtx, itemId: Id<"items">, now: number) {
  const pending = await pendingItemBatches(ctx);
  const open = pending.find((batch) => batch.windowEndsAt > now);
  if (open) {
    if (!open.itemIds.includes(itemId)) {
      await ctx.db.patch(open._id, { itemIds: [...open.itemIds, itemId] });
    }
    return open._id;
  }
  const windowEndsAt = now + TODAY_BATCH_WINDOW_MS;
  const batchId = await ctx.db.insert("itemPushBatches", { windowEndsAt, itemIds: [itemId] });
  await ctx.scheduler.runAt(windowEndsAt, flushBatchRef, { batchId });
  return batchId;
}

// Direct messages can belong to any account. Never put them in the owner's item batch.
export async function holdDirect(ctx: MutationCtx, userId: string, id: Id<"mailboxMessages">) {
  const { quietHours } = effectivePreferences(await preferencesRow(ctx, userId));
  const end = quietHours && quietHoursEndAt(Date.now(), quietHours);
  if (!end) return false;
  const open = await ctx.db
    .query("itemPushBatches")
    .withIndex("by_recipient_sent", (q) => q.eq("recipient", userId).eq("sentAt", undefined))
    .order("desc")
    .first();
  let batchId;
  if (open?.directIds && open.windowEndsAt === end && open.directIds.length < 100) {
    batchId = open._id;
    await ctx.db.patch(batchId, { directIds: [...open.directIds, id] });
  } else {
    batchId = await ctx.db.insert("itemPushBatches", {
      recipient: userId,
      windowEndsAt: end,
      itemIds: [],
      directIds: [id],
    });
    await ctx.scheduler.runAt(end, flushBatchRef, { batchId });
  }
  await ctx.db.patch(id, { quietBatchId: batchId });
  return true;
}

async function planDirectBatch(
  ctx: MutationCtx,
  batch: Doc<"itemPushBatches">,
  userId: string,
  now: number,
): Promise<Planned> {
  const { quietHours } = effectivePreferences(await preferencesRow(ctx, userId));
  const end = quietHours && quietHoursEndAt(now, quietHours);
  if (end) {
    await ctx.db.patch(batch._id, { windowEndsAt: end });
    await ctx.scheduler.runAt(end, flushBatchRef, { batchId: batch._id });
    return null;
  }
  const due = [];
  for (const id of batch.directIds ?? []) {
    const message = await ctx.db.get(id);
    if (!message || message.userId !== userId || message.quietBatchId !== batch._id) continue;
    const muted = await senderMutes(ctx, userId, message.source, "today");
    if (message.read || muted) {
      await ctx.db.patch(id, {
        finishedAt: now,
        suppressedReason: muted ? "source_muted" : "read",
      });
    } else due.push(message);
  }
  const directIds = due.map((m) => m._id);
  await ctx.db.patch(batch._id, { sentMailboxIds: directIds, sentAt: now, directIds: undefined });
  if (!due.length) return null;
  const badge = (await accountFor(ctx, userId))?.unread ?? 0;
  const first = due[0];
  const push: Push =
    due.length === 1
      ? directPush({
          id: first._id,
          title: first.title,
          body: first.body,
          source: await sourceInfo(ctx, first.source),
          data: JSON.parse(first.dataJson ?? "{}"),
          badge,
        })
      : summaryPush(
          await Promise.all(
            due.slice(0, 2).map(async (message) => ({
              title: message.title,
              body: message.body,
              sourceInfo: await sourceInfo(ctx, message.source),
            })),
          ),
          due.length,
          badge,
          await sourceInfo(ctx, "cowtail"),
          String(batch._id),
        );
  return { userId, push, itemIds: [], directIds };
}

// An item a maintenance window covers is recorded against the window and pushes nothing.
async function heldForMaintenance(ctx: MutationCtx, item: Doc<"items">, now: number) {
  const window = await coveringWindow(ctx, item, now);
  if (!window) return undefined;
  if (item.maintenanceWindowId !== window._id) {
    await ctx.db.patch(item._id, { maintenanceWindowId: window._id });
  }
  return { maintenanceWindowId: String(window._id) };
}

// The owner's service or workload mute that keeps this item's push quiet, if any.
async function itemMutes(
  ctx: QueryCtx,
  userId: string,
  item: Doc<"items">,
  urgency: Doc<"items">["urgency"],
) {
  return await senderMutes(ctx, userId, item.source, urgency, (await itemWorkload(ctx, item))?.key);
}

async function messageRead(ctx: QueryCtx, item: Doc<"items">) {
  return item.mailboxId && (await ctx.db.get(item.mailboxId))?.read === true;
}

async function leftOpenStateSince(ctx: QueryCtx, itemId: Id<"items">, since: number) {
  const events = await ctx.db
    .query("itemEvents")
    .withIndex("by_item_at", (q) => q.eq("itemId", itemId).gte("at", since))
    .collect();
  // A later reopening owns a fresh alert. An older retry cannot follow it.
  return events.some(
    (event) =>
      (event.type === "state_changed" || event.type === "resolved") &&
      event.payload.from === "open",
  );
}

/**
 * Decides what one delivery of an item does and records it as a `notified` event: skip it,
 * add it to the open `today` batch, or push it now and schedule the next re-send.
 */
export const planDelivery = internalMutation({
  args: {
    itemId: v.id("items"),
    reason: deliveryReasonValidator,
    attempt: v.number(),
    chainStartedAt: v.optional(v.number()),
    now: v.number(),
  },
  handler: async (ctx, { itemId, reason, attempt, chainStartedAt, now }): Promise<Planned> => {
    const item = await ctx.db.get(itemId);
    if (!item) return null;
    const decided = { trigger: reason, attempt };
    const skip = async (why: string, extra: Record<string, unknown> = {}) => {
      await recordDecision(ctx, itemId, now, { ...decided, decision: "skipped", why, ...extra });
      return null;
    };

    const userId = cowtailOwnerUserId();
    if (!userId) return await skip("no_owner");
    if (item.state !== "open") return await skip("not_open");
    if (!itemIsLive(item) || (item.expiresAt !== undefined && item.expiresAt <= now))
      return await skip("handled");
    if ((reason === "resend" || reason === "created") && (await messageRead(ctx, item)))
      return await skip("read");
    // Producer remindAt and owner snoozes both wake as reminders. Only a snooze has a
    // recorded owner action, including snoozes scheduled by older versions.
    const latestAction =
      reason === "reminder"
        ? await ctx.db
            .query("itemEvents")
            .withIndex("by_item_type_at", (q) => q.eq("itemId", itemId).eq("type", "action_taken"))
            .order("desc")
            .first()
        : null;
    if (latestAction?.payload.type !== "snooze") {
      const held = await heldForMaintenance(ctx, item, now);
      if (held) return await skip("maintenance", held);
      const muted = await itemMutes(ctx, userId, item, item.urgency);
      if (muted) return await skip(muted);
    }
    // A requested reminder pushes once, at least as loud as today.
    if (reason === "reminder") {
      const urgency = item.urgency === "now" ? "now" : "today";
      return {
        userId,
        push: itemPush({ ...(await pushItem(ctx, item)), urgency }, await ownerBadgeCount(ctx)),
        itemIds: [itemId],
      };
    }
    if (item.urgency === "whenever") return await skip("whenever");
    if (reason === "resend" && item.urgency !== "now") return await skip("not_now");
    if (
      reason === "resend" &&
      chainStartedAt !== undefined &&
      (await leftOpenStateSince(ctx, itemId, chainStartedAt))
    ) {
      return await skip("superseded");
    }

    // General-purpose messages interrupt once. Urgent items also default to one alert
    // unless the owner opted in to repeats, checked again before each retry. Messages join the
    // held batch during the owner's quiet hours.
    const once = item.message || (await senderAlertsOnce(ctx, userId, item.source));
    if (reason === "resend" && once) return await skip("alert_once");
    const { quietHours } =
      item.message && item.urgency === "today"
        ? effectivePreferences(await preferencesRow(ctx, userId))
        : { quietHours: null };
    if (
      item.urgency === "today" &&
      (!item.message || (quietHours && quietHoursEndAt(now, quietHours) !== undefined))
    ) {
      const batchId = await joinTodayBatch(ctx, itemId, now);
      await recordDecision(ctx, itemId, now, {
        ...decided,
        decision: "batched",
        batchId: String(batchId),
      });
      return null;
    }

    if (!once && attempt < MAX_RESENDS) {
      await ctx.scheduler.runAt(now + RESEND_INTERVAL_MS, deliverItemRef, {
        itemId,
        reason: "resend",
        attempt: attempt + 1,
        chainStartedAt: chainStartedAt ?? now,
      });
    }
    return {
      userId,
      push: itemPush(await pushItem(ctx, item), await ownerBadgeCount(ctx)),
      itemIds: [itemId],
    };
  },
});

/**
 * Closes a `today` batch when its window ends. Inside quiet hours it waits for their end
 * instead; items that closed meanwhile drop out. The batch is sent once.
 */
export const planBatch = internalMutation({
  args: { batchId: v.id("itemPushBatches"), now: v.number() },
  handler: async (ctx, { batchId, now }): Promise<Planned> => {
    const batch = await ctx.db.get(batchId);
    if (!batch || batch.sentAt !== undefined) return null;
    if (batch.directIds)
      return batch.recipient ? planDirectBatch(ctx, batch, batch.recipient, now) : null;
    const userId = cowtailOwnerUserId();
    if (!userId) return null;

    const decided = { trigger: "batch", batchId: String(batchId) };
    // An item a maintenance window started since covers leaves the batch silently.
    const items: Doc<"items">[] = [];
    const removed = new Set<Id<"items">>();
    for (const item of await Promise.all(batch.itemIds.map((id) => ctx.db.get(id)))) {
      if (!item) continue;
      if (
        item.state === "open" &&
        (!itemIsLive(item) || (item.expiresAt !== undefined && item.expiresAt <= now))
      ) {
        removed.add(item._id);
        await recordDecision(ctx, item._id, now, {
          ...decided,
          decision: "skipped",
          why: "handled",
        });
        continue;
      }
      if (item.state === "open" && item.urgency === "today" && (await messageRead(ctx, item))) {
        removed.add(item._id);
        await recordDecision(ctx, item._id, now, { ...decided, decision: "skipped", why: "read" });
        continue;
      }
      const held = item.state === "open" && (await heldForMaintenance(ctx, item, now));
      const muted =
        !held &&
        item.state === "open" &&
        item.urgency === "today" &&
        (await itemMutes(ctx, userId, item, "today"));
      if (!held && !muted) {
        items.push(item);
        continue;
      }
      removed.add(item._id);
      await recordDecision(ctx, item._id, now, {
        ...decided,
        decision: "skipped",
        why: held ? "maintenance" : muted,
        ...held,
      });
    }
    if (removed.size)
      await ctx.db.patch(batchId, { itemIds: batch.itemIds.filter((id) => !removed.has(id)) });
    // An item raised to `now` was pushed on its own.
    const due = items.filter((item) => item.state === "open" && item.urgency === "today");

    const { quietHours } = effectivePreferences(await preferencesRow(ctx, userId));
    const quietEnd = quietHours ? quietHoursEndAt(now, quietHours) : undefined;
    if (quietEnd !== undefined && due.length > 0) {
      await ctx.db.patch(batchId, { windowEndsAt: quietEnd });
      await ctx.scheduler.runAt(quietEnd, flushBatchRef, { batchId });
      for (const item of due) {
        await recordDecision(ctx, item._id, now, {
          ...decided,
          decision: "held",
          why: "quiet_hours",
          until: quietEnd,
        });
      }
      return null;
    }

    const sentMailboxIds = [];
    for (const item of due) sentMailboxIds.push(await saveItemMessage(ctx, userId, item, true));
    await ctx.db.patch(batchId, { sentAt: now, recipient: userId, sentMailboxIds });
    for (const item of items) {
      if (due.includes(item)) continue;
      await recordDecision(ctx, item._id, now, {
        ...decided,
        decision: "skipped",
        why: item.state === "open" ? "not_today" : "not_open",
      });
    }
    if (due.length === 0) return null;
    return {
      userId,
      push: batchPush(
        await Promise.all(due.map((item) => pushItem(ctx, item))),
        await ownerBadgeCount(ctx),
        await sourceInfo(ctx, "cowtail"),
        String(batchId),
      ),
      itemIds: due.map((item) => item._id),
    };
  },
});

const isHandled = (item: Doc<"items"> | null) => !item || !itemIsLive(item);

// The `today` batches that pushed this item.
async function pushedBatches(ctx: QueryCtx, itemId: Id<"items">) {
  const events = await ctx.db
    .query("itemEvents")
    .withIndex("by_item_at", (q) => q.eq("itemId", itemId))
    .collect();
  const batches: Doc<"itemPushBatches">[] = [];
  for (const event of events) {
    if (event.type !== "notified" || event.payload.decision !== "pushed") continue;
    const batchId = ctx.db.normalizeId("itemPushBatches", String(event.payload.batchId ?? ""));
    const batch = batchId && (await ctx.db.get(batchId));
    if (batch) batches.push(batch);
  }
  return batches;
}

/**
 * The handled items grouped for the app, which removes a batch notification only when one push
 * names all its items: an item, joined by every item of its batch once none of them is live,
 * though the others were handled in earlier windows.
 */
async function handledGroups(ctx: QueryCtx, itemIds: Id<"items">[]) {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of itemIds) {
    if (!isHandled(await ctx.db.get(id))) continue;
    const group = [String(id)];
    for (const batch of await pushedBatches(ctx, id)) {
      const members = await Promise.all(batch.itemIds.map((member) => ctx.db.get(member)));
      if (members.every(isHandled)) group.push(...batch.itemIds.map(String));
    }
    const fresh = [...new Set(group)].filter((member) => !seen.has(member));
    for (const member of fresh) seen.add(member);
    if (fresh.length > 0) groups.push(fresh);
  }
  return groups;
}

/**
 * Closes the items that stopped being live since its window opened into background pushes,
 * carrying the badge as it stands when they send. An item live again by then is left out, so
 * its notification stays.
 */
export const planItemSync = internalMutation({
  args: { syncId: v.id("itemSyncPushes"), now: v.number() },
  handler: async (ctx, { syncId, now }) => {
    const sync = await ctx.db.get(syncId);
    if (!sync || sync.sentAt !== undefined) return null;
    await ctx.db.patch(syncId, { sentAt: now });
    const userId = cowtailOwnerUserId();
    const groups = await handledGroups(ctx, sync.itemIds);
    if (!userId || groups.length === 0) return null;
    return { userId, pushes: itemSyncPushes(groups, await ownerBadgeCount(ctx)) };
  },
});

export const recordPush = internalMutation({
  args: {
    itemIds: v.array(v.id("items")),
    directIds: v.optional(v.array(v.id("mailboxMessages"))),
    payload: v.record(v.string(), v.any()),
    now: v.number(),
  },
  handler: async (ctx, { itemIds, directIds, payload, now }) => {
    for (const id of directIds ?? []) {
      // The producer's idempotency receipt remains the original acceptance.
      await ctx.db.patch(id, { finishedAt: now, quietSent: payload.sent });
    }
    for (const itemId of itemIds) {
      await recordDecision(ctx, itemId, now, { ...payload, decision: "pushed" });
    }
  },
});

async function sendPlanned(
  ctx: Parameters<typeof sendPushToUser>[0],
  planned: NonNullable<Planned>,
  decided: Record<string, unknown>,
) {
  const result = await sendPushToUser(ctx, { userId: planned.userId, ...planned.push });
  await ctx.runMutation(recordPushRef, {
    itemIds: planned.itemIds,
    directIds: planned.directIds,
    payload: {
      ...decided,
      title: planned.push.title,
      sent: result.sent,
      failed: result.failed,
    },
    now: Date.now(),
  });
}

/** The only path from an item to APNs. */
export const deliverItem = internalAction({
  args: {
    itemId: v.id("items"),
    reason: deliveryReasonValidator,
    attempt: v.optional(v.number()),
    chainStartedAt: v.optional(v.number()),
  },
  handler: async (ctx, { itemId, reason, attempt = 0, chainStartedAt }) => {
    const planned = await ctx.runMutation(planDeliveryRef, {
      itemId,
      reason,
      attempt,
      chainStartedAt,
      now: Date.now(),
    });
    if (planned) await sendPlanned(ctx, planned, { trigger: reason, attempt });
  },
});

export const flushBatch = internalAction({
  args: { batchId: v.id("itemPushBatches") },
  handler: async (ctx, { batchId }) => {
    const planned = await ctx.runMutation(planBatchRef, { batchId, now: Date.now() });
    if (planned) {
      await sendPlanned(ctx, planned, {
        trigger: "batch",
        batchId: String(batchId),
        size: planned.itemIds.length,
      });
    }
  },
});

// iOS throttles background pushes, so this is only the fast path; the app also applies the
// inbox's `badge` and `liveItemIds` on every load and every return to the foreground.
export const flushItemSync = internalAction({
  args: { syncId: v.id("itemSyncPushes") },
  handler: async (ctx, { syncId }) => {
    const planned = await ctx.runMutation(planItemSyncRef, { syncId, now: Date.now() });
    if (!planned) return;
    for (const push of planned.pushes)
      await sendPushToUser(ctx, { userId: planned.userId, ...push });
  },
});
