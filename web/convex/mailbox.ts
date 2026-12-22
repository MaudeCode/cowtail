import {
  messageLanes,
  type ItemSyncPushData,
  type MailboxDelivery,
} from "@maudecode/cowtail-protocol";
import { makeFunctionReference, type WithoutSystemFields } from "convex/server";
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { dateOnlyForInstant, resolveRoundupTimeZone } from "./roundup";
import { messageBriefValidator, messageLaneValidator } from "./itemValidators";
import {
  alertContext,
  awaitsResponse,
  itemIsLive,
  itemStandingOf,
  itemStatus,
  itemTitle,
  messageBrief,
  readClears,
} from "./itemModel";
import { transitionItem } from "./items";
import { sourceInfo, sourceInfoValidator } from "./sources";
import { cowtailOwnerUserId } from "./owner";
import { sendPushToUser } from "./pushDelivery";
import { muteMessageSender, workloadState, workloadValidator } from "./notificationPreferences";
import { itemWorkload } from "./workloads";
import { incidentMembers } from "./incidents";

// Owner item batches are unaddressed until sent. Direct digests always have a recipient.
export function pendingItemBatches(ctx: QueryCtx) {
  return ctx.db
    .query("itemPushBatches")
    .withIndex("by_recipient_sent", (q) => q.eq("recipient", undefined).eq("sentAt", undefined))
    .collect();
}

export const accountFor = (ctx: QueryCtx, userId: string) =>
  ctx.db
    .query("mailboxAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();

const syncBadge = makeFunctionReference<"action", { userId: string }>("mailbox:sendBadge");
const continueHistory = makeFunctionReference<"mutation", { userId: string }>(
  "mailbox:importHistoryPage",
);

async function changeUnread(
  ctx: MutationCtx,
  userId: string,
  delta: number,
  readIds: Id<"mailboxMessages">[] = [],
  batchId?: Id<"itemPushBatches">,
) {
  const account = await accountFor(ctx, userId);
  const unread = (account?.unread ?? 0) + delta;
  if (unread < 0) throw Error("Invalid mailbox unread count");
  if (!account) {
    await ctx.db.insert("mailboxAccounts", { userId, unread });
    return unread;
  }
  const schedule = account.active && !account.badgePending;
  // Coalesce clears with the existing badge push. Keep the most recent identifiers
  // inside APNs' payload budget even when a read-all spans thousands of rows.
  await ctx.db.patch(account._id, {
    unread,
    ...(schedule ? { badgePending: true } : {}),
    ...(account.active && readIds.length
      ? { pendingReadIds: [...new Set([...(account.pendingReadIds ?? []), ...readIds])].slice(-64) }
      : {}),
    ...(account.active && batchId
      ? { pendingBatchIds: [...new Set([...(account.pendingBatchIds ?? []), batchId])].slice(-12) }
      : {}),
  });
  if (schedule) await ctx.scheduler.runAfter(1000, syncBadge, { userId });
  return unread;
}

export async function saveMessage(
  ctx: MutationCtx,
  fields: WithoutSystemFields<Doc<"mailboxMessages">>,
  read = false,
) {
  const id = await ctx.db.insert("mailboxMessages", {
    ...fields,
    receivedAt: fields.receivedAt ?? Date.now(),
    read,
  });
  if (!read) await changeUnread(ctx, fields.userId, 1);
  return id;
}

export async function saveItemMessage(
  ctx: MutationCtx,
  userId: string,
  item: Doc<"items">,
  historical = false,
) {
  if (item.mailboxId) return item.mailboxId;
  const id = await saveMessage(
    ctx,
    {
      userId,
      source: item.source,
      title: item.title,
      body: item.body,
      links: item.links,
      itemId: item._id,
      hasTitle: !item.message || item.message.title !== undefined,
      receivedAt: item.createdAt,
    },
    historical,
  );
  await ctx.db.patch(item._id, { mailboxId: id });
  return id;
}

export async function removeItemMessage(ctx: MutationCtx, id: Id<"mailboxMessages">) {
  const message = await ctx.db.get(id);
  if (!message) return;
  await ctx.db.delete(id);
  if (message.read === false) await changeUnread(ctx, message.userId, -1);
}

async function itemHandled(ctx: QueryCtx, item: Doc<"items">) {
  return itemStatus((await itemStandingOf(ctx, item)).standing) === "handled";
}

// The owner read the item: that clears it, unless its sender waits for a response or Hermes is
// still on its alert. Every write that marks a message read ends here.
async function settleRead(
  ctx: MutationCtx,
  itemId: Id<"items"> | undefined,
  { actor, at = Date.now(), notify }: { actor: string; at?: number; notify?: boolean },
) {
  const item = itemId && (await ctx.db.get(itemId));
  if (!item || !itemIsLive(item)) return;
  if (!readClears(item, (await alertContext(ctx, item)).workflow)) return;
  await transitionItem(ctx, item, "acked", {
    actor,
    at,
    notify,
    payload: { reason: "Read" },
  });
}

// Reads an item from its own page or row. Clearing it reads its message; the message of an alert
// Hermes is still on is read alone.
export async function readItem(ctx: MutationCtx, item: Doc<"items">, actor: string, at: number) {
  await settleRead(ctx, item._id, { actor, at });
  const message = item.mailboxId && (await ctx.db.get(item.mailboxId));
  if (message?.read === false) await markUnreadRowsRead(ctx, message.userId, [message]);
}

// Keeps an item and its message in step after either the item or its alert changed:
// - An alert the owner had read goes back to open once Hermes takes it up again.
// - An item that waits to be read has an unread message, so a returned snooze or a finished
//   investigation is unread again and reading it clears it.
// - When the item becomes handled, its unread message is read. The message remembers it was
//   handled, so one the owner marks unread again stays unread until the item reopens and is
//   handled again.
export async function followItem(ctx: MutationCtx, itemId: Id<"items">): Promise<boolean> {
  const item = await ctx.db.get(itemId);
  if (!item) return false;
  const clears = readClears(item, (await alertContext(ctx, item)).workflow);
  if (item.state === "acked" && !clears && !awaitsResponse(item)) {
    await transitionItem(ctx, item, "open", { actor: "cowtail", at: Date.now(), notify: false });
    return false;
  }
  const message = item.mailboxId && (await ctx.db.get(item.mailboxId));
  if (!message) return false;
  if (clears && itemIsLive(item) && message.read !== false) {
    // Dated now, so a Mark all as read already under way leaves it.
    await ctx.db.patch(message._id, {
      read: false,
      readChangedAt: Date.now(),
      itemHandled: false,
    });
    await changeUnread(ctx, message.userId, 1);
    return false;
  }
  const handled = await itemHandled(ctx, item);
  if (handled === (message.itemHandled ?? false)) return false;
  const read = handled && message.read === false;
  await ctx.db.patch(message._id, { itemHandled: handled, ...(read ? { read: true } : {}) });
  if (read) await changeUnread(ctx, message.userId, -1);
  return read;
}

const readHandledRef = makeFunctionReference<"mutation", { cursor?: string | null }>(
  "mailbox:readHandledMessages",
);

// Run at deploy: brings messages and items from before they followed each other in step, one
// page per run, each page scheduling the next. An unread message whose item was handled is
// read, and an open item whose message was read is cleared. A second run changes nothing.
export const readHandledMessages = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ read: v.number(), isDone: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("mailboxMessages")
      .paginate({ cursor: cursor ?? null, numItems: 100 });
    let read = 0;
    for (const message of page.page) {
      if (!message.itemId) continue;
      if (message.read === true) {
        await settleRead(ctx, message.itemId, { actor: message.userId, notify: false });
      } else if (message.read === false && (await followItem(ctx, message.itemId))) read += 1;
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, readHandledRef, { cursor: page.continueCursor });
    return { read, isDone: page.isDone };
  },
});

// Historical messages predate read receipts. Import them as read so an upgrade never
// badges the whole archive. New messages are projected atomically at acceptance.
async function prepare(ctx: MutationCtx, userId: string) {
  const account = await accountFor(ctx, userId);
  if (account?.historyComplete) return false;
  const limit = 8;
  const oldItems =
    userId === cowtailOwnerUserId()
      ? await ctx.db
          .query("items")
          .withIndex("by_mailbox", (q) => q.eq("mailboxId", undefined))
          .order("desc")
          .take(limit)
      : [];
  for (const item of oldItems) await saveItemMessage(ctx, userId, item, true);
  const oldDirect = await ctx.db
    .query("mailboxMessages")
    .withIndex("by_recipient_read_received", (q) => q.eq("userId", userId).eq("read", undefined))
    .take(limit);
  for (const message of oldDirect)
    await ctx.db.patch(message._id, { receivedAt: Math.floor(message._creationTime), read: true });
  const pending = oldItems.length === limit || oldDirect.length === limit;
  const flags = { active: true, historyComplete: !pending };
  if (account) await ctx.db.patch(account._id, flags);
  else await ctx.db.insert("mailboxAccounts", { userId, unread: 0, ...flags });
  return pending;
}

async function importPage(ctx: MutationCtx, userId: string) {
  const pending = await prepare(ctx, userId);
  const account = await accountFor(ctx, userId);
  if (account) {
    const importJob = pending
      ? await ctx.scheduler.runAfter(0, continueHistory, { userId })
      : undefined;
    if (importJob || account.importJob) await ctx.db.patch(account._id, { importJob });
  }
}

export const importHistoryPage = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await importPage(ctx, userId);
    return null;
  },
});

export const prepareHistory = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const a = await accountFor(ctx, userId);
    if (a?.historyComplete) return null;
    const job = a?.importJob && (await ctx.db.system.get(a.importJob));
    if (job?.state.kind !== "pending" && job?.state.kind !== "inProgress")
      await importPage(ctx, userId);
    return null;
  },
});

const rowFields = {
  id: v.string(),
  source: sourceInfoValidator,
  title: v.string(),
  hasTitle: v.boolean(),
  bodyPreview: v.string(),
  receivedAt: v.number(),
  receivedDate: v.string(),
  brief: v.optional(messageBriefValidator),
  unread: v.boolean(),
  itemId: v.optional(v.id("items")),
  workload: v.optional(workloadValidator),
  itemStatus: v.optional(
    v.union(v.literal("needs_you"), v.literal("in_progress"), v.literal("handled")),
  ),
};
const mailboxRows = v.array(v.object(rowFields));
const mailboxDetail = v.object({
  ...rowFields,
  earlier: v.optional(mailboxRows),
  body: v.string(),
  links: v.array(v.object({ label: v.string(), url: v.string() })),
  dataJson: v.optional(v.string()),
  delivery: v.object({
    outcome: v.union(
      v.literal("sent"),
      v.literal("suppressed"),
      v.literal("failed"),
      v.literal("pending"),
    ),
    reason: v.optional(
      v.union(
        v.literal("source_muted"),
        v.literal("workload_muted"),
        v.literal("whenever"),
        v.literal("maintenance"),
        v.literal("handled"),
      ),
    ),
  }),
});

const mailboxPageArgs = {
  userId: v.string(),
  source: v.optional(v.string()),
  unread: v.optional(v.boolean()),
  status: rowFields.itemStatus,
  q: v.optional(v.string()),
  cursor: v.optional(v.string()),
  limit: v.number(),
};
async function row(
  ctx: QueryCtx,
  message: Doc<"mailboxMessages">,
  zone = resolveRoundupTimeZone(),
  item?: Doc<"items"> | null,
  incidentCounts = new Map<Id<"incidents">, Promise<number>>(),
) {
  if (!item && message.itemId) item = await ctx.db.get(message.itemId);
  const receivedAt = message.receivedAt ?? Math.floor(message._creationTime);
  const status = item ? await itemStandingOf(ctx, item) : undefined;
  const incident = item?.incidentId;
  if (incident && !incidentCounts.has(incident)) {
    incidentCounts.set(
      incident,
      incidentMembers(ctx, incident).then((members) => members.length),
    );
  }
  const related = incident && (await incidentCounts.get(incident));
  const named = item ? await itemWorkload(ctx, item) : undefined;
  const workload = named && (await workloadState(ctx, message.userId, named));
  return {
    id: String(message._id),
    source: await sourceInfo(ctx, message.source),
    title: item?.alertId ? itemTitle(item) : message.title,
    hasTitle: message.hasTitle ?? true,
    bodyPreview: Array.from(message.body).slice(0, 220).join(""),
    receivedAt,
    receivedDate: dateOnlyForInstant(new Date(receivedAt), zone),
    unread: message.read === false,
    itemId: message.itemId,
    ...(workload ? { workload } : {}),
    itemStatus: status ? itemStatus(status.standing) : undefined,
    brief: item && status ? messageBrief(item, status, related) : undefined,
  };
}

// The user's unread messages received at or before `before`, from `source` alone when given,
// oldest first.
function unreadUpTo(ctx: QueryCtx, userId: string, source: string | undefined, before: number) {
  const messages = ctx.db.query("mailboxMessages");
  return source !== undefined
    ? messages.withIndex("by_recipient_source_read_received", (i) =>
        i.eq("userId", userId).eq("source", source).eq("read", false).lte("receivedAt", before),
      )
    : messages.withIndex("by_recipient_read_received", (i) =>
        i.eq("userId", userId).eq("read", false).lte("receivedAt", before),
      );
}

function matchesText(m: Doc<"mailboxMessages">, needle?: string) {
  return !needle || [m.title, m.body, m.source].some((s) => s.toLowerCase().includes(needle));
}

export const list = internalQuery({
  args: mailboxPageArgs,
  returns: v.object({
    messages: mailboxRows,
    highlights: v.array(v.object({ lane: messageLaneValidator, ids: v.array(v.string()) })),
    badge: v.number(),
    historyPending: v.boolean(),
    nextCursor: v.optional(v.string()),
    readAll: v.optional(v.object({ before: v.number(), source: v.optional(v.string()) })),
  }),
  handler: async (ctx, { userId, source, unread, status, q, cursor, limit }) => {
    const messages = ctx.db.query("mailboxMessages");
    const query =
      source !== undefined
        ? unread !== undefined
          ? messages.withIndex("by_recipient_source_read_received", (i) =>
              i.eq("userId", userId).eq("source", source).eq("read", !unread),
            )
          : messages.withIndex("by_recipient_source_received", (i) =>
              i.eq("userId", userId).eq("source", source),
            )
        : unread !== undefined
          ? messages.withIndex("by_recipient_read_received", (i) =>
              i.eq("userId", userId).eq("read", !unread),
            )
          : messages.withIndex("by_recipient_received", (i) => i.eq("userId", userId));
    const page = await query.order("desc").paginate({ numItems: limit, cursor: cursor ?? null });
    const needle = q?.trim().toLowerCase();
    const zone = resolveRoundupTimeZone();
    const incidentCounts = new Map<Id<"incidents">, Promise<number>>();
    const rows = await Promise.all(
      page.page.map(async (message) => {
        const item = message.itemId && (await ctx.db.get(message.itemId));
        if (
          needle &&
          !matchesText(message, needle) &&
          !(
            item &&
            [itemTitle(item), item.latestUpdate?.text].some((s) =>
              s?.toLowerCase().includes(needle),
            )
          )
        )
          return;
        const entry = await row(ctx, message, zone, item, incidentCounts);
        if (status && entry.itemStatus !== status) return;
        const related = item?.incidentId || item?.deploymentKey;
        return {
          entry,
          group:
            related ||
            (!entry.brief ||
            entry.brief.lane === "recent" ||
            (entry.brief.lane === "settled" && entry.brief.kind === "message")
              ? `sender:${entry.source.slug}`
              : entry.id),
        };
      }),
    );
    const matches = rows.filter((m) => m !== undefined);
    const kept = matches.map((m) => m.entry);
    // Preserve every receipt in the chronological list. The briefing shows one representative
    // per incident/release stream, with pending decisions first even after the owner reads them.
    const seen = new Set<string>();
    const highlights = messageLanes.flatMap((lane) => {
      const candidates = matches.filter(({ entry }) => (entry.brief?.lane ?? "recent") === lane);
      if (lane === "attention")
        candidates.sort(
          (a, b) => (a.entry.brief?.expiresAt ?? Infinity) - (b.entry.brief?.expiresAt ?? Infinity),
        );
      const ids: string[] = [];
      for (const { entry, group } of candidates) {
        if (seen.has(group)) continue;
        seen.add(group);
        if (ids.length < 4) ids.push(entry.id);
      }
      return ids.length ? [{ lane, ids }] : [];
    });
    const account = await accountFor(ctx, userId);
    // Mark all as read reaches up to the newest message a first page lists, when any unread
    // message from the filtered sender is that old or older.
    // A time and sender cutoff would read messages outside a search or standing filter.
    const newest = cursor || status || needle ? undefined : kept[0];
    const before = newest?.receivedAt;
    const offered = before !== undefined && (await unreadUpTo(ctx, userId, source, before).first());
    return {
      messages: kept,
      highlights,
      badge: account?.unread ?? 0,
      historyPending: !account?.historyComplete,
      nextCursor: page.isDone ? undefined : page.continueCursor,
      ...(offered ? { readAll: { before, ...(source !== undefined ? { source } : {}) } } : {}),
    };
  },
});

async function findMessage(ctx: MutationCtx, userId: string, id: string) {
  let key = ctx.db.normalizeId("mailboxMessages", id);
  if (!key && userId === cowtailOwnerUserId()) {
    const item = ctx.db.normalizeId("items", id);
    const legacy = item && (await ctx.db.get(item));
    key = legacy ? await saveItemMessage(ctx, userId, legacy, true) : null;
  }
  const message = key && (await ctx.db.get(key));
  return message?.userId === userId ? message : null;
}

// Why a skipped item push was left out, as the message page names it.
const skipReasons: Record<string, MailboxDelivery["reason"]> = {
  source_muted: "source_muted",
  workload_muted: "workload_muted",
  whenever: "whenever",
  // Only an item lowered to `whenever` leaves a batch unpushed while open.
  not_today: "whenever",
  maintenance: "maintenance",
  not_open: "handled",
  handled: "handled",
};

// What became of the message's notification. A direct send records its own outcome; an item
// message reads its item's delivery decisions, where any push a device took counts as sent.
async function delivery(ctx: QueryCtx, message: Doc<"mailboxMessages">): Promise<MailboxDelivery> {
  if (!message.itemId) {
    if (message.suppressedReason === "read") return { outcome: "suppressed" };
    if (message.suppressedReason)
      return { outcome: "suppressed", reason: message.suppressedReason };
    if (message.quietSent !== undefined)
      return { outcome: message.quietSent > 0 ? "sent" : "failed" };
    if (message.quietBatchId && !message.finishedAt) return { outcome: "pending" };
    if (!message.deliveryResultJson) return { outcome: "pending" };
    const receipt = JSON.parse(message.deliveryResultJson) as { sent?: number };
    return { outcome: (receipt.sent ?? 0) > 0 ? "sent" : "failed" };
  }
  const itemId = message.itemId;
  const decisions = (
    await ctx.db
      .query("itemEvents")
      .withIndex("by_item_type_at", (q) => q.eq("itemId", itemId).eq("type", "notified"))
      .collect()
  ).map((event) => event.payload as { decision?: string; why?: string; sent?: number });
  const pushes = decisions.filter((decision) => decision.decision === "pushed");
  if (pushes.some((push) => (push.sent ?? 0) > 0)) return { outcome: "sent" };
  if (pushes.length > 0) return { outcome: "failed" };
  const last = decisions.at(-1);
  if (last?.decision !== "skipped") return { outcome: "pending" };
  const reason = skipReasons[last.why ?? ""];
  return reason ? { outcome: "suppressed", reason } : { outcome: "suppressed" };
}

async function detail(ctx: QueryCtx, message: Doc<"mailboxMessages">, item?: Doc<"items"> | null) {
  return {
    ...(await row(ctx, message, undefined, item)),
    body: message.body,
    links: message.links ?? [],
    dataJson: message.dataJson,
    delivery: await delivery(ctx, message),
  };
}

export const get = internalMutation({
  returns: v.union(v.null(), mailboxDetail),
  args: { userId: v.string(), id: v.string() },
  handler: async (ctx, { userId, id }) => {
    const m = await findMessage(ctx, userId, id);
    if (!m) return null;
    // Only the open page reads previous messages. List reads and badge writes stay small.
    const before = m.receivedAt ?? Math.floor(m._creationTime);
    // Alert detail already carries prior firings. A sender can cover unrelated incidents.
    const item = m.itemId && (await ctx.db.get(m.itemId));
    const previous =
      item &&
      (item.alertId || item.deploymentKey || item.kind === "approval" || item.kind === "question")
        ? []
        : await ctx.db
            .query("mailboxMessages")
            .withIndex("by_recipient_source_received", (q) =>
              q
                .eq("userId", userId)
                .eq("source", m.source)
                .gte("receivedAt", 0)
                .lt("receivedAt", before),
            )
            .order("desc")
            .take(3);
    return {
      ...(await detail(ctx, m, item)),
      earlier: await Promise.all(previous.map((msg) => row(ctx, msg))),
    };
  },
});

export const setRead = internalMutation({
  returns: v.union(v.null(), v.object({ badge: v.number(), message: mailboxDetail })),
  args: {
    userId: v.string(),
    id: v.string(),
    read: v.boolean(),
    muteSenderForHour: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, id, read, muteSenderForHour }) => {
    const m = await findMessage(ctx, userId, id);
    if (!m) return null;
    if (read && muteSenderForHour) await muteMessageSender(ctx, userId, m.source);
    const account = await accountFor(ctx, userId);
    if (!account?.active) await importPage(ctx, userId);
    // Even a write that changes nothing is the owner's latest choice, which Mark all as read keeps.
    const changed = (m.read ?? true) !== read;
    // An unread mark holds until the item next becomes handled, not at its next change.
    const item = changed && !read && m.itemId && (await ctx.db.get(m.itemId));
    await ctx.db.patch(m._id, {
      readChangedAt: Date.now(),
      ...(changed ? { read, receivedAt: m.receivedAt ?? Math.floor(m._creationTime) } : {}),
      ...(item ? { itemHandled: await itemHandled(ctx, item) } : {}),
    });
    const badge = changed
      ? await changeUnread(ctx, userId, read ? -1 : 1, read ? [m._id] : [])
      : ((await accountFor(ctx, userId))?.unread ?? 0);
    if (read) await settleRead(ctx, m.itemId, { actor: userId });
    return { message: await detail(ctx, { ...m, read }), badge };
  },
});

const readAllPage = 200;
const readAllArgs = {
  userId: v.string(),
  source: v.optional(v.string()),
  before: v.number(),
  // Set on the scheduled batches: where the last batch stopped, and when the request began.
  cursor: v.optional(v.string()),
  startedAt: v.optional(v.number()),
};
const continueReadAll = makeFunctionReference<"mutation", ObjectType<typeof readAllArgs>>(
  "mailbox:readAll",
);

// Marks read the user's unread messages received at or before `before`, from `source` alone when
// given. Each transaction takes one page and schedules the next from where it stopped, so a
// message marked unread behind it is not taken again, and a message whose flag the owner set
// since the request began keeps that choice.
export const readAll = internalMutation({
  returns: v.object({ badge: v.number(), changed: v.number() }),
  args: readAllArgs,
  handler: async (ctx, { userId, source, before, cursor, startedAt = Date.now() }) => {
    const account = await accountFor(ctx, userId);
    if (!account?.active) await importPage(ctx, userId);
    const page = await unreadUpTo(ctx, userId, source, before).paginate({
      numItems: readAllPage,
      cursor: cursor ?? null,
    });
    const marked = page.page.filter((m) => (m.readChangedAt ?? 0) < startedAt);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, continueReadAll, {
        userId,
        before,
        startedAt,
        cursor: page.continueCursor,
        ...(source !== undefined ? { source } : {}),
      });
    return markUnreadRowsRead(ctx, userId, marked);
  },
});

async function markUnreadRowsRead(
  ctx: MutationCtx,
  userId: string,
  marked: Doc<"mailboxMessages">[],
  batchId?: Id<"itemPushBatches">,
) {
  for (const m of marked) {
    await ctx.db.patch(m._id, { read: true });
    await settleRead(ctx, m.itemId, { actor: userId });
  }
  const badge =
    marked.length || batchId
      ? await changeUnread(
          ctx,
          userId,
          -marked.length,
          marked.map((m) => m._id),
          batchId,
        )
      : ((await accountFor(ctx, userId))?.unread ?? 0);
  return { badge, changed: marked.length };
}

async function announcedMessages(ctx: QueryCtx, userId: string, id: string) {
  const key = ctx.db.normalizeId("itemPushBatches", id);
  const batch = key && (await ctx.db.get(key));
  return batch && batch.recipient === userId ? batch.sentMailboxIds : undefined;
}

export const readBatch = internalMutation({
  args: { userId: v.string(), id: v.string() },
  returns: v.union(v.null(), v.object({ badge: v.number(), changed: v.number() })),
  handler: async (ctx, { userId, id }) => {
    const ids = await announcedMessages(ctx, userId, id);
    if (!ids) return null;
    if (!(await accountFor(ctx, userId))?.active) await importPage(ctx, userId);
    const marked = [];
    for (const mid of ids) {
      const message = await ctx.db.get(mid);
      if (message?.userId === userId && message.read === false) marked.push(message);
    }
    return markUnreadRowsRead(
      ctx,
      userId,
      marked,
      ctx.db.normalizeId("itemPushBatches", id) ?? undefined,
    );
  },
});

export const batch = internalQuery({
  returns: v.union(
    v.null(),
    v.object({ messages: mailboxRows, nextOffset: v.optional(v.number()) }),
  ),
  args: {
    userId: v.string(),
    id: v.string(),
    offset: v.number(),
    limit: v.number(),
    source: v.optional(v.string()),
    q: v.optional(v.string()),
    unread: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, id, offset, limit, source, q, unread }) => {
    const ids = await announcedMessages(ctx, userId, id);
    if (!ids) return null;
    const needle = q?.trim().toLowerCase();
    const slice = ids.slice(offset, offset + limit);
    const messages = [];
    for (const mid of slice) {
      const m = await ctx.db.get(mid);
      if (
        m?.userId === userId &&
        (!source || m.source === source) &&
        (unread === undefined || (m.read === false) === unread) &&
        matchesText(m, needle)
      )
        messages.push(await row(ctx, m));
    }
    return {
      messages,
      nextOffset: offset + limit < ids.length ? offset + limit : undefined,
    };
  },
});

export const takeBadge = internalMutation({
  args: { userId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      badge: v.number(),
      readMessageIds: v.array(v.string()),
      readBatchIds: v.array(v.string()),
    }),
  ),
  handler: async (ctx, { userId }) => {
    const a = await accountFor(ctx, userId);
    if (!a?.badgePending) return null;
    await ctx.db.patch(a._id, {
      badgePending: false,
      pendingReadIds: undefined,
      pendingBatchIds: undefined,
    });
    // A read then unread before the sync goes out must not clear that message.
    const messages = await Promise.all((a.pendingReadIds ?? []).map((id) => ctx.db.get(id)));
    const readMessageIds = messages.flatMap((m) =>
      m?.userId === userId && m.read ? [String(m._id)] : [],
    );
    return { badge: a.unread, readMessageIds, readBatchIds: a.pendingBatchIds ?? [] };
  },
});
const takeBadgeRef = makeFunctionReference<
  "mutation",
  { userId: string },
  { badge: number; readMessageIds: string[]; readBatchIds: string[] } | null
>("mailbox:takeBadge");
export const sendBadge = internalAction({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const pending = await ctx.runMutation(takeBadgeRef, { userId });
    if (pending !== null) {
      const { badge, readMessageIds, readBatchIds } = pending;
      const data: ItemSyncPushData = {
        type: "item_sync",
        badge,
        itemIds: [],
        ...(readMessageIds.length ? { readMessageIds } : {}),
        ...(readBatchIds.length ? { readBatchIds } : {}),
      };
      await sendPushToUser(ctx, {
        userId,
        data,
        pushType: "background",
        priority: 5,
      });
    }
    return null;
  },
});
