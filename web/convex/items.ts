import {
  type InvestigationEvidenceStep,
  type ItemEventType,
  type ItemKind,
  type ItemState,
  type ItemUrgency,
} from "@maudecode/cowtail-protocol";
import { ConvexError, type Infer, v } from "convex/values";
import { makeFunctionReference, type WithoutSystemFields } from "convex/server";

import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  alertContext,
  deploymentKey,
  messageBrief,
  alertItemState,
  alertItemUrgency,
  alertOwnerActions,
  alertWorkflowState,
  awaitsResponse,
  itemAvailableActions,
  itemIsLive,
  itemNeedsOwner,
  itemStandingOf,
  itemSubtitle,
  itemTitle,
  memoryNode,
  terminalItemStates,
} from "./itemModel";
import {
  itemActionValidator,
  itemAnswerValidator,
  itemKindValidator,
  itemStateValidator,
  itemUrgencyValidator,
} from "./itemValidators";
import { fixesForAlert } from "./fixes";
import { findPriorOccurrences } from "./priorOccurrences";
import { withRunbookCalls } from "./runbookModel";
import { approvalsNeedAuth, effectiveDelivery } from "./notificationPreferences";
import { dateOnlyForInstant, resolveRoundupWindow } from "./roundup";
import {
  accountFor,
  pendingItemBatches,
  followItem,
  readItem,
  saveItemMessage,
  removeItemMessage,
} from "./mailbox";
import { cowtailOwnerUserId } from "./owner";
import { sourceByTokenHash, sourceInfo } from "./sources";
import { groupAlertItem, incidentMembers, incidentSummary, settleIncident } from "./incidents";

type ItemFields = WithoutSystemFields<Doc<"items">>;
type NewItem = Omit<
  ItemFields,
  "state" | "createdAt" | "updatedAt" | "resolvedAt" | "snoozedUntil" | "occurrenceCount"
> & { occurrenceCount?: number };
// Every field but `state` and the fields that move with it; only transitionItem writes those.
type ItemContentPatch = Partial<
  Omit<ItemFields, "state" | "resolvedAt" | "snoozedUntil" | "createdAt">
>;

type Transition = {
  actor: string;
  at: number;
  snoozedUntil?: number;
  payload?: Record<string, unknown>;
  // False for writes that replay history, such as the alert backfill: they push nothing.
  notify?: boolean;
  // Why a move to `open` pushes: `reopened` unless a snooze ran out.
  delivery?: ItemDeliveryReason;
};

export function itemErrorCode(error: unknown): string | undefined {
  return error instanceof ConvexError && typeof error.data?.code === "string"
    ? error.data.code
    : undefined;
}

export async function appendItemEvent(
  ctx: MutationCtx,
  itemId: Id<"items">,
  type: ItemEventType,
  actor: string,
  at: number,
  payload: Record<string, unknown> = {},
  // An incident's event about this member.
  { incidentId }: { incidentId?: Id<"incidents"> } = {},
) {
  await ctx.db.insert("itemEvents", { itemId, incidentId, at, type, actor, payload });
  if (type === "hermes_update" && typeof payload.text === "string") {
    await ctx.db.patch(itemId, { latestUpdate: { text: payload.text, at } });
  }
}

async function patchItemContent(ctx: MutationCtx, id: Id<"items">, patch: ItemContentPatch) {
  await ctx.db.patch(id, patch);
}

// --- Delivery -----------------------------------------------------------------------

export type ItemDeliveryReason = "created" | "urgency_raised" | "reopened" | "resend" | "reminder";

const deliverItemRef = makeFunctionReference<
  "action",
  { itemId: Id<"items">; reason: ItemDeliveryReason }
>("itemDelivery:deliverItem");

// Every push for an item runs through itemDelivery.deliverItem, which decides what it sends.
async function scheduleDelivery(ctx: MutationCtx, itemId: Id<"items">, reason: ItemDeliveryReason) {
  await ctx.scheduler.runAfter(0, deliverItemRef, { itemId, reason });
}

// Items that stop being live within this window go out in one background push.
export const ITEM_SYNC_WINDOW_MS = 3_000;

const flushItemSyncRef = makeFunctionReference<"action", { syncId: Id<"itemSyncPushes"> }>(
  "itemDelivery:flushItemSync",
);

// The item stopped being live: the owner's devices update their badge and drop its push.
async function queueItemSync(ctx: MutationCtx, itemId: Id<"items">, now: number) {
  const pending = await ctx.db
    .query("itemSyncPushes")
    .withIndex("by_sentAt", (q) => q.eq("sentAt", undefined))
    .first();
  if (pending) {
    if (!pending.itemIds.includes(itemId)) {
      await ctx.db.patch(pending._id, { itemIds: [...pending.itemIds, itemId] });
    }
    return;
  }
  const sendAt = now + ITEM_SYNC_WINDOW_MS;
  const syncId = await ctx.db.insert("itemSyncPushes", { sendAt, itemIds: [itemId] });
  await ctx.scheduler.runAt(sendAt, flushItemSyncRef, { syncId });
}

const urgencyRank: Record<ItemUrgency, number> = { whenever: 0, today: 1, now: 2 };

function raisesUrgency(from: ItemUrgency, to: ItemUrgency) {
  return urgencyRank[to] > urgencyRank[from];
}

// The owner's override for this source and kind, `source:kind` before `source`.
async function ownerDelivery(
  ctx: QueryCtx,
  item: { source: string; kind: ItemKind; urgency: ItemUrgency; critical?: boolean },
) {
  return await effectiveDelivery(ctx, cowtailOwnerUserId(), item);
}

/**
 * The only writer of `items.state`. Creating an item and every later state change append
 * the timeline event that records it; a transition to the current state writes nothing.
 */
export async function transitionItem(
  ctx: MutationCtx,
  target: Doc<"items"> | { create: NewItem },
  to: ItemState,
  { actor, at, snoozedUntil, payload = {}, notify = true, delivery = "reopened" }: Transition,
): Promise<Id<"items">> {
  const timing = {
    updatedAt: at,
    resolvedAt: to === "resolved" ? at : undefined,
    snoozedUntil: to === "snoozed" ? snoozedUntil : undefined,
  };

  if ("create" in target) {
    const id = await ctx.db.insert("items", {
      occurrenceCount: 1,
      ...target.create,
      ...(await ownerDelivery(ctx, target.create)),
      state: to,
      createdAt: at,
      ...timing,
    });
    const owner = cowtailOwnerUserId();
    if (owner) await saveItemMessage(ctx, owner, (await ctx.db.get(id))!);
    await appendItemEvent(ctx, id, "created", actor, at, { ...payload, state: to });
    // A reminder created snoozed stays silent until it returns.
    if (notify && to === "open") await scheduleDelivery(ctx, id, "created");
    await followItem(ctx, id);
    return id;
  }

  const item = target;
  if (item.state === to && item.snoozedUntil === timing.snoozedUntil) return item._id;
  await ctx.db.patch(item._id, { state: to, ...timing });
  if (to === "snoozed") await leaveTodayBatch(ctx, item._id);
  if (notify && to === "open") await scheduleDelivery(ctx, item._id, delivery);
  if (notify && itemIsLive(item) && !itemIsLive({ ...item, state: to })) {
    await queueItemSync(ctx, item._id, at);
  }
  await appendItemEvent(
    ctx,
    item._id,
    to === "resolved" ? "resolved" : "state_changed",
    actor,
    at,
    {
      ...payload,
      from: item.state,
      to,
    },
  );
  if (item.incidentId) {
    await settleIncident(ctx, item.incidentId, {
      now: at,
      reopened: terminalItemStates.has(item.state) && !terminalItemStates.has(to),
    });
  }
  await followItem(ctx, item._id);
  return item._id;
}

// A snooze takes the item out of the `today` batch still waiting to send: whether it returns
// on time or by hand, nothing from before the snooze pushes it.
async function leaveTodayBatch(ctx: MutationCtx, itemId: Id<"items">) {
  const pending = await pendingItemBatches(ctx);
  for (const batch of pending) {
    if (batch.itemIds.includes(itemId)) {
      await ctx.db.patch(batch._id, { itemIds: batch.itemIds.filter((id) => id !== itemId) });
    }
  }
}

async function requireItem(ctx: QueryCtx, rawId: string): Promise<Doc<"items">> {
  const id = ctx.db.normalizeId("items", rawId);
  const item = id ? await ctx.db.get(id) : null;
  if (!item) throw new ConvexError({ code: "ITEM_NOT_FOUND" });
  return item;
}

function requireOpenItem(item: Doc<"items">) {
  if (terminalItemStates.has(item.state)) {
    throw new ConvexError({ code: "ITEM_CLOSED", state: item.state });
  }
}

// One answer per item waits for its producer at a time; the producer closes the item after
// applying it, and a closed item takes no more answers.
async function queueItemResponse(
  ctx: MutationCtx,
  itemId: Id<"items">,
  answer: Doc<"itemResponses">["answer"],
  now: number,
) {
  const waiting = await ctx.db
    .query("itemResponses")
    .withIndex("by_itemId_status", (q) => q.eq("itemId", itemId).eq("status", "pending"))
    .first();
  if (waiting) throw new ConvexError({ code: "ANSWER_PENDING" });
  await ctx.db.insert("itemResponses", {
    itemId,
    answer,
    status: "pending",
    availableAt: now,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  });
}

// --- Alert-linked items -------------------------------------------------------------

function webUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

function alertItemContent(alert: Doc<"alerts">) {
  const sourceUrl = webUrl(alert.generatorURL);
  const context: Record<string, string> = {
    namespace: alert.namespace,
    severity: alert.severity,
    outcome: alert.outcome,
  };
  if (alert.node) context.node = alert.node;
  if (typeof alert.labels?.pod === "string" && alert.labels.pod.trim())
    context.pod = alert.labels.pod.trim();
  if (alertWorkflowState(alert) === "classifiedNoise") context.disposition = "noise";

  return {
    source: alert.source ?? "manual",
    kind: "alert" as const,
    urgency: alertItemUrgency(alert.severity),
    // A critical severity is the sender asking for critical delivery, as `urgency: "critical"` is.
    critical: alert.severity.toLowerCase() === "critical" || undefined,
    title: alert.alertname,
    body: alert.summary,
    links: sourceUrl ? [{ label: "Source", url: sourceUrl }] : [],
    context,
  };
}

async function itemForAlert(ctx: QueryCtx, alertId: Id<"alerts">) {
  return await ctx.db
    .query("items")
    .withIndex("by_alertId", (q) => q.eq("alertId", alertId))
    .first();
}

/**
 * Brings the alert's item in line with the alert: creates it on first sight, records
 * repeats, refreshes its content and moves its state. An owner's snooze holds while the alert
 * stays open; a reopened alert reopens a closed item.
 */
export async function syncAlertItem(
  ctx: MutationCtx,
  alertId: Id<"alerts">,
  { actor, now, notify = true }: { actor: string; now: number; notify?: boolean },
) {
  const alert = await ctx.db.get(alertId);
  if (!alert) return;
  const raw = alertItemContent(alert);
  const content = { ...raw, ...(await ownerDelivery(ctx, raw)) };
  const occurrenceCount = alert.occurrenceCount ?? 1;
  const workflow = alertWorkflowState(alert);
  const wanted = alertItemState(workflow);
  // Timeline events stay in the order Cowtail records them, so a state change lands at
  // `now`, never at the alert's own (possibly earlier) end time.
  const closedAt = Math.max(now, alert.timestamp);

  let item = await itemForAlert(ctx, alertId);
  if (!item) {
    const id = await transitionItem(
      ctx,
      {
        create: {
          ...content,
          occurrenceCount,
          actions: [{ type: "ack" }, { type: "snooze" }],
          alertId,
        },
      },
      "open",
      { actor, at: alert.timestamp, notify },
    );
    // A replay of history, such as the backfill, groups nothing.
    const groupKey =
      notify && alert.sourceEventId ? (await ctx.db.get(alert.sourceEventId))?.groupKey : undefined;
    if (groupKey) await groupAlertItem(ctx, id, groupKey, now);
    if (wanted === "resolved") {
      await transitionItem(ctx, (await ctx.db.get(id))!, "resolved", {
        actor,
        at: closedAt,
        payload: { workflow },
        notify,
      });
    }
    return;
  }

  const changed = Object.entries(content).some(
    ([key, value]) => JSON.stringify(item![key as keyof typeof content]) !== JSON.stringify(value),
  );
  if (changed || occurrenceCount !== item.occurrenceCount) {
    await patchItemContent(ctx, item._id, { ...content, occurrenceCount, updatedAt: now });
  }
  if (occurrenceCount > item.occurrenceCount) {
    await appendItemEvent(ctx, item._id, "repeated", actor, now, { occurrenceCount });
  }
  // A closed item that reopens below is delivered as reopened.
  if (
    notify &&
    !terminalItemStates.has(item.state) &&
    raisesUrgency(item.urgency, content.urgency)
  ) {
    await scheduleDelivery(ctx, item._id, "urgency_raised");
  }

  item = (await ctx.db.get(item._id))!;
  if (wanted === "resolved") {
    await transitionItem(ctx, item, "resolved", {
      actor,
      at: closedAt,
      payload: { workflow },
      notify,
    });
  } else if (terminalItemStates.has(item.state)) {
    await transitionItem(ctx, item, "open", { actor, at: now, payload: { workflow }, notify });
  }
  // An alert's outcome or the owner's call can settle an item without moving its state.
  await followItem(ctx, item._id);
}

export async function recordAlertDispatch(
  ctx: MutationCtx,
  alertId: Id<"alerts">,
  jobId: Id<"investigationJobs">,
  now: number,
) {
  const item = await itemForAlert(ctx, alertId);
  if (!item) return;
  await patchItemContent(ctx, item._id, { investigationJobId: jobId, updatedAt: now });
  await appendItemEvent(ctx, item._id, "dispatched", "cowtail", now, {
    investigationJobId: String(jobId),
  });
  // A new investigation reopens an item the owner had read.
  await followItem(ctx, item._id);
}

/**
 * The writer of an investigation job's status and alert. A job's status feeds its alert
 * item's standing, so the item's message follows every change.
 */
export async function patchInvestigationJob(
  ctx: MutationCtx,
  id: Id<"investigationJobs">,
  patch: Partial<WithoutSystemFields<Doc<"investigationJobs">>>,
) {
  await ctx.db.patch(id, patch);
  const job = await ctx.db.get(id);
  const item = job && (await itemForAlert(ctx, job.alertId));
  if (item) await followItem(ctx, item._id);
}

// What Hermes found when it finished the alert's investigation, with the steps it recorded.
export async function recordAlertHermesUpdate(
  ctx: MutationCtx,
  alertId: Id<"alerts">,
  now: number,
  { text, evidence }: { text: string; evidence?: InvestigationEvidenceStep[] },
) {
  const item = await itemForAlert(ctx, alertId);
  if (!item) return;
  const payload = evidence?.length ? { text, evidence } : { text };
  await appendItemEvent(ctx, item._id, "hermes_update", "hermes", now, payload);
  await patchItemContent(ctx, item._id, { updatedAt: now });
}

export async function deleteItemsForAlert(ctx: MutationCtx, alertId: Id<"alerts">) {
  const items = await ctx.db
    .query("items")
    .withIndex("by_alertId", (q) => q.eq("alertId", alertId))
    .collect();
  for (const item of items) {
    const events = await ctx.db
      .query("itemEvents")
      .withIndex("by_item_at", (q) => q.eq("itemId", item._id))
      .collect();
    for (const event of events) await ctx.db.delete(event._id);
    if (item.mailboxId) await removeItemMessage(ctx, item.mailboxId);
    await ctx.db.delete(item._id);
  }
}

// --- Records ------------------------------------------------------------------------

function investigationResult(alert: Doc<"alerts">) {
  const rootCause = alert.rootCause?.trim() || undefined;
  // Initial ingest bookkeeping isn't an action Hermes took.
  const action =
    alert.action.startsWith("Recorded by Cowtail Alertmanager ingest.") ||
    alert.action === "Alertmanager reported this alert resolved."
      ? undefined
      : alert.action.trim() || undefined;
  const ownerNote = alert.ownerNote?.trim() || undefined;
  return rootCause || action || ownerNote ? { rootCause, action, ownerNote } : undefined;
}

// The app badge, open items that need the owner, and the live items whose notification stays,
// from every open item rather than the inbox's bounded read.
// ponytail: reads every open item per push; add a counter when open items number thousands.
export async function ownerNotificationState(ctx: QueryCtx) {
  const owner = cowtailOwnerUserId();
  const mailbox = owner ? await accountFor(ctx, owner) : null;
  const open = await ctx.db
    .query("items")
    .withIndex("by_state_updatedAt", (q) => q.eq("state", "open"))
    .collect();
  let badge = 0;
  const liveItemIds: string[] = [];
  for (const item of open) {
    if (itemIsLive(item)) liveItemIds.push(String(item._id));
    if (!mailbox?.active && itemNeedsOwner(item, (await alertContext(ctx, item)).workflow))
      badge += 1;
  }
  return { badge: mailbox?.active ? mailbox.unread : badge, liveItemIds };
}

export async function ownerBadgeCount(ctx: QueryCtx) {
  const owner = cowtailOwnerUserId();
  const mailbox = owner && (await accountFor(ctx, owner));
  return mailbox && mailbox.active ? mailbox.unread : (await ownerNotificationState(ctx)).badge;
}

export async function itemRecord(ctx: QueryCtx, item: Doc<"items">) {
  const {
    _id,
    _creationTime,
    alertId,
    investigationJobId,
    maintenanceWindowId,
    incidentId,
    groupKey: _groupKey,
    deploymentKey: _deploymentKey,
    previousVersion: _previousVersion,
    recoveredDeployment: _recoveredDeployment,
    ...fields
  } = item;
  const status = await itemStandingOf(ctx, item);
  const { alert, jobs, workflow, needsOwner, investigationStep, resolvedAt, outcome, standing } =
    status;
  const incident = incidentId ? await incidentSummary(ctx, incidentId) : undefined;
  return {
    ...fields,
    title: itemTitle(item),
    brief: messageBrief(item, status, incident?.memberCount),
    alertSignal:
      alert && (alert.status === "firing" || alert.status === "resolved")
        ? {
            name: alert.alertname,
            firing: alert.status === "firing",
            since:
              alert.status === "firing"
                ? (alert.startsAt ?? alert.timestamp)
                : (alert.resolvedAt ?? alert.endsAt ?? alert.timestamp),
            memoryNode: memoryNode(alert.alertname, alert.node),
          }
        : undefined,
    id: String(_id),
    sourceInfo: await sourceInfo(ctx, item.source),
    alertId: alertId ? String(alertId) : undefined,
    investigationJobId: investigationJobId ? String(investigationJobId) : undefined,
    maintenanceWindowId: maintenanceWindowId ? String(maintenanceWindowId) : undefined,
    needsOwner,
    needsOwnerWhenOpen:
      item.state === "snoozed" ? itemNeedsOwner({ ...item, state: "open" }, workflow) : undefined,
    availableActions: await withRunbookCalls(ctx, itemAvailableActions(item, workflow)),
    contextOrder: Object.keys(item.context).sort(),
    alertActions: jobs ? alertOwnerActions(jobs) : undefined,
    investigationResult: alert ? investigationResult(alert) : undefined,
    approvalNeedsAuth: item.actions.some(
      (action) => action.type === "approve" || action.type === "deny",
    )
      ? await approvalsNeedAuth(ctx)
      : undefined,
    subtitle: itemSubtitle(item),
    investigationStep,
    outcome,
    standing,
    resolvedAfterMs:
      resolvedAt === undefined ? undefined : Math.max(0, resolvedAt - item.createdAt),
    fix: alertId ? (await fixesForAlert(ctx, alertId))[0] : undefined,
    incident,
  };
}

// The inbox and item lists hold one member per incident, which stands for the incident.
function oneRecordPerIncident(records: ItemRecord[], seen: Set<string>) {
  return records.filter((record) => {
    if (!record.incident) return true;
    if (seen.has(record.incident.id)) return false;
    seen.add(record.incident.id);
    return true;
  });
}

// An event as the clients read it; a finished investigation's evidence ships as its own field.
export function eventRecord({
  _id,
  _creationTime,
  itemId,
  incidentId,
  payload,
  ...event
}: Doc<"itemEvents">) {
  const { evidence, ...rest } = payload;
  return {
    ...event,
    id: String(_id),
    itemId: itemId ? String(itemId) : undefined,
    incidentId: incidentId ? String(incidentId) : undefined,
    payload: rest,
    evidence,
  };
}

type ItemRecord = Awaited<ReturnType<typeof itemRecord>>;

function matchesSearch(record: ItemRecord, q: string) {
  const needle = q.toLowerCase();
  // A member of an incident also matches its incident's title, which its row shows.
  return [
    record.title,
    record.alertSignal?.name ?? "",
    record.subtitle ?? "",
    record.body,
    record.incident?.title ?? "",
  ].some((text) => text.toLowerCase().includes(needle));
}

// --- Functions ----------------------------------------------------------------------

// The fields a producer sends to create an item; `create` and the Hermes hook ingest take them.
export const createItemRequest = v.object({
  source: v.string(),
  kind: itemKindValidator,
  urgency: itemUrgencyValidator,
  critical: v.optional(v.boolean()),
  title: v.string(),
  body: v.optional(v.string()),
  links: v.optional(v.array(v.object({ label: v.string(), url: v.string() }))),
  context: v.optional(v.record(v.string(), v.string())),
  dedupeKey: v.optional(v.string()),
  actions: v.optional(v.array(itemActionValidator)),
  replyTo: v.optional(v.record(v.string(), v.any())),
  expiresAt: v.optional(v.number()),
  remindAt: v.optional(v.number()),
});

type CreateItemRequest = Infer<typeof createItemRequest>;

/**
 * The open item a source's `dedupeKey` names, if any. A dedupeKey belongs to its source:
 * another source's item never answers for it.
 */
export async function openItemByDedupeKey(
  ctx: QueryCtx,
  source: string,
  dedupeKey: string,
  release?: string,
) {
  const matches = await ctx.db
    .query("items")
    .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
    .collect();
  return matches.find(
    (item) =>
      item.source === source &&
      !terminalItemStates.has(item.state) &&
      (!release || (item.deploymentKey ?? deploymentKey(item)) === release),
  );
}

// A successful installation retires outstanding failures in this release stream. It
// never settles a different repository, sender, target or a producer's pending decision.
async function reconcileDeployment(
  ctx: MutationCtx,
  key: string,
  request: CreateItemRequest,
  now: number,
) {
  const previous = await ctx.db
    .query("items")
    .withIndex("by_deployment_created", (q) => q.eq("deploymentKey", key).eq("kind", "done"))
    .order("desc")
    .first();
  let recovered = false;
  if (request.kind === "done") {
    for (const state of ["open", "acked", "snoozed"] as const) {
      const failures = await ctx.db
        .query("items")
        .withIndex("by_deployment_state", (q) =>
          q.eq("deploymentKey", key).eq("kind", "failure").eq("state", state),
        )
        .take(50);
      for (const failure of failures) {
        if (failure.replyTo || failure.actions.length) continue;
        await transitionItem(ctx, failure, "resolved", {
          actor: request.source,
          at: now,
          payload: { reason: `Installed ${request.context!.tag}` },
        });
        await ctx.db.patch(failure._id, { recoveredDeployment: request.context!.tag });
        recovered = true;
      }
    }
  }
  return {
    deploymentKey: key,
    previousVersion: previous?.context.tag,
    recoveredDeployment: recovered ? request.context!.tag : undefined,
  };
}

/** Creates an item, or records a repeat on the open item that shares its `dedupeKey`. */
export async function createItem(
  ctx: MutationCtx,
  { remindAt, ...request }: CreateItemRequest,
  now: number,
) {
  const actor = request.source;
  const deployment = deploymentKey(request);
  if (request.dedupeKey) {
    const open = await openItemByDedupeKey(ctx, request.source, request.dedupeKey, deployment);
    // A failed reinstall after success must reach the owner. Only the same result is a repeat.
    if (open && deployment && open.kind === "done" && request.kind === "failure") {
      await transitionItem(ctx, open, "resolved", {
        actor,
        at: now,
        payload: { reason: "A later installation failed" },
      });
      // The owner has read the last one, so this one is news: it gets its own message and push.
    } else if (open?.state === "acked" && !awaitsResponse(open)) {
      await transitionItem(ctx, open, "resolved", {
        actor,
        at: now,
        payload: { reason: "Reported again after it was read" },
      });
    } else if (open && (!deployment || open.kind === request.kind)) {
      const occurrenceCount = open.occurrenceCount + 1;
      const { urgency, critical } = await ownerDelivery(ctx, request);
      const raised = raisesUrgency(open.urgency, urgency) || (critical === true && !open.critical);
      await patchItemContent(ctx, open._id, {
        occurrenceCount,
        updatedAt: now,
        ...(raised ? { urgency, critical } : {}),
      });
      await appendItemEvent(ctx, open._id, "repeated", actor, now, {
        occurrenceCount,
        title: request.title,
        ...(raised ? { urgency } : {}),
      });
      if (raised) await scheduleDelivery(ctx, open._id, "urgency_raised");
      return { id: String(open._id), created: false, occurrenceCount };
    }
  }

  const release = deployment ? await reconcileDeployment(ctx, deployment, request, now) : undefined;
  const id = await transitionItem(
    ctx,
    {
      create: {
        ...request,
        ...release,
        body: request.body ?? "",
        links: request.links ?? [],
        context: request.context ?? {},
        actions: request.actions ?? [],
      },
    },
    // A reminder waits snoozed until its time, when returnSnoozedItems brings it back.
    remindAt !== undefined && remindAt > now ? "snoozed" : "open",
    { actor, at: now, snoozedUntil: remindAt },
  );
  return { id: String(id), created: true, occurrenceCount: 1 };
}

// Authenticate and accept in the same transaction so token rotation and concurrent retries
// cannot race the insert. A message key survives acknowledgement and resolution.
export const acceptMessage = internalMutation({
  args: {
    tokenHash: v.string(),
    message: v.string(),
    title: v.optional(v.string()),
    priority: v.optional(
      v.union(v.literal("normal"), v.literal("urgent"), v.literal("silent"), v.literal("critical")),
    ),
    links: createItemRequest.fields.links,
    idempotencyKey: v.optional(v.string()),
  },
  returns: v.union(v.null(), v.object({ id: v.id("items"), created: v.boolean() })),
  handler: async (ctx, { tokenHash, message, title, priority, links, idempotencyKey }) => {
    const sender = await sourceByTokenHash(ctx, tokenHash);
    if (!sender?.enabled) return null;
    if (idempotencyKey !== undefined) {
      const existing = await ctx.db
        .query("items")
        .withIndex("by_source_messageKey", (q) =>
          q.eq("source", sender.slug).eq("message.idempotencyKey", idempotencyKey),
        )
        .unique();
      if (existing) return { id: existing._id, created: false };
    }
    const urgency =
      priority === "critical" || priority === "urgent"
        ? "now"
        : priority === "silent"
          ? "whenever"
          : "today";
    const id = await transitionItem(
      ctx,
      {
        create: {
          source: sender.slug,
          kind: "fyi",
          urgency,
          critical: priority === "critical" || undefined,
          title: title ?? sender.displayName,
          body: message,
          links: links ?? [],
          actions: [],
          context: {},
          message: { title, idempotencyKey },
        },
      },
      "open",
      { actor: sender.slug, at: Date.now() },
    );
    return { id, created: true };
  },
});

export const create = internalMutation({
  args: { ...createItemRequest.fields, now: v.number() },
  handler: async (ctx, { now, ...request }) => await createItem(ctx, request, now),
});

export const appendEvent = internalMutation({
  args: {
    id: v.string(),
    event: v.union(
      v.object({ type: v.literal("hermes_update"), text: v.string() }),
      v.object({
        type: v.literal("state_changed"),
        to: v.union(v.literal("resolved"), v.literal("expired")),
        reason: v.optional(v.string()),
      }),
    ),
    actor: v.string(),
    // Set for a source token, which may only touch its own source's items.
    source: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, { id, event, actor, source, now }) => {
    const item = await requireItem(ctx, id);
    if (source !== undefined && item.source !== source) {
      throw new ConvexError({ code: "ITEM_OTHER_SOURCE" });
    }
    if (event.type === "hermes_update") {
      await appendItemEvent(ctx, item._id, "hermes_update", actor, now, { text: event.text });
      await patchItemContent(ctx, item._id, { updatedAt: now });
      return;
    }
    if (item.state === event.to) return;
    requireOpenItem(item);
    await transitionItem(ctx, item, event.to, {
      actor,
      at: now,
      payload: event.reason ? { reason: event.reason } : {},
    });
  },
});

export const applyAction = internalMutation({
  args: {
    id: v.string(),
    action: v.union(
      itemAnswerValidator,
      v.object({ type: v.literal("snooze"), until: v.number() }),
      v.object({ type: v.literal("unsnooze") }),
      v.object({ type: v.literal("read") }),
    ),
    actor: v.string(),
    now: v.number(),
    authenticated: v.optional(v.boolean()),
  },
  handler: async (ctx, { id, action, actor, now, authenticated }) => {
    const item = await requireItem(ctx, id);
    requireOpenItem(item);

    // Acknowledging an item whose sender does not wait for it is reading it.
    if (action.type === "read" || (action.type === "ack" && !awaitsResponse(item))) {
      await readItem(ctx, item, actor, now);
      return;
    }

    // The owner brings a snoozed item back now; they are looking at it, so nothing pushes.
    if (action.type === "unsnooze") {
      if (item.state !== "snoozed") throw new ConvexError({ code: "ITEM_NOT_SNOOZED" });
      await appendItemEvent(ctx, item._id, "action_taken", actor, now, { ...action });
      await transitionItem(ctx, item, "open", { actor, at: now, notify: false });
      return;
    }

    // An answer sent without Face ID is refused while the owner requires it.
    // An older app sends no flag at all; that counts as no Face ID too.
    if (authenticated !== true && (action.type === "approve" || action.type === "deny")) {
      if (await approvalsNeedAuth(ctx)) throw new ConvexError({ code: "APPROVAL_NEEDS_AUTH" });
    }

    if (action.type === "snooze" && action.until <= now) {
      throw new ConvexError({ code: "INVALID_SNOOZE" });
    }
    const offered = itemAvailableActions(item).find((candidate) => candidate.type === action.type);
    if (action.type !== "ack" && action.type !== "snooze") {
      const chosenOptionOffered =
        action.type !== "choose" ||
        (offered?.type === "choose" && offered.options.includes(action.option));
      if (!offered || !chosenOptionOffered) {
        throw new ConvexError({ code: "ACTION_NOT_OFFERED", action: action.type });
      }
    }

    // An answer to an action the producer declared goes back to it; Cowtail's own ack, which
    // the producer never asked to hear about, stays here.
    const declared = item.actions.some((candidate) => candidate.type === action.type);
    if (declared && item.replyTo && action.type !== "snooze") {
      await queueItemResponse(ctx, item._id, action, now);
    }
    await appendItemEvent(ctx, item._id, "action_taken", actor, now, { ...action });
    if (action.type === "ack") {
      await transitionItem(ctx, item, "acked", { actor, at: now });
    } else if (action.type === "snooze") {
      await transitionItem(ctx, item, "snoozed", { actor, at: now, snoozedUntil: action.until });
    } else {
      // The producer closes the item once it has applied the answer; until then the item
      // waits on the producer, not the owner.
      await patchItemContent(ctx, item._id, { updatedAt: now, answeredAt: now });
      if (itemIsLive(item)) await queueItemSync(ctx, item._id, now);
    }
  },
});

const EXPIRE_BATCH_SIZE = 100;

// Runs every minute: an item still waiting past its deadline expires. An item whose answer is
// on its way to the producer waits for the producer, who resolves or expires it.
export const expireDueItems = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const state of ["open", "acked", "snoozed"] as const) {
      const due = await ctx.db
        .query("items")
        .withIndex("by_state_expiresAt", (q) =>
          q.eq("state", state).gte("expiresAt", 0).lte("expiresAt", now),
        )
        .take(EXPIRE_BATCH_SIZE);
      for (const item of due) {
        const answering = await ctx.db
          .query("itemResponses")
          .withIndex("by_itemId_status", (q) => q.eq("itemId", item._id).eq("status", "pending"))
          .first();
        if (answering) continue;
        await transitionItem(ctx, item, "expired", {
          actor: "cowtail",
          at: now,
          payload: { reason: "The deadline passed without an answer" },
        });
      }
    }
  },
});

const RETURN_BATCH_SIZE = 100;

// Runs every minute: a snoozed item whose time has come returns to the inbox and reminds the
// owner, who asked for it.
export const returnSnoozedItems = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("items")
      .withIndex("by_state_snoozedUntil", (q) =>
        q.eq("state", "snoozed").gte("snoozedUntil", 0).lte("snoozedUntil", now),
      )
      .take(RETURN_BATCH_SIZE);
    for (const item of due) {
      // Past its deadline it is expireDueItems' to close, whichever job runs first.
      if (item.expiresAt !== undefined && item.expiresAt <= now) continue;
      await transitionItem(ctx, item, "open", {
        actor: "cowtail",
        at: now,
        payload: { reason: "reminder" },
        delivery: "reminder",
      });
    }
  },
});

// A History day count reads at most this many items of the day, so a producer that floods
// one day cannot make History fail; past it, the count stops growing.
const DAY_COUNT_READ_LIMIT = 1000;

export const list = internalQuery({
  args: {
    state: v.optional(itemStateValidator),
    needsOwner: v.optional(v.boolean()),
    source: v.optional(v.string()),
    kind: v.optional(itemKindValidator),
    outcome: v.optional(v.string()),
    alertId: v.optional(v.string()),
    q: v.optional(v.string()),
    from: v.optional(v.number()),
    to: v.optional(v.number()),
    limit: v.number(),
    cursor: v.optional(v.string()),
    timeZone: v.string(),
  },
  handler: async (ctx, args) => {
    const { source, kind, outcome, q, from, to, timeZone } = args;
    // The alert filter reads the alert's own item, incident or not.
    const collapse = args.alertId === undefined;
    // Only an open item can need the owner, so that filter reads open items alone.
    const state = args.needsOwner ? (args.state ?? "open") : args.state;
    const filtered = async (item: Doc<"items">) => {
      if (state !== undefined && item.state !== state) return null;
      if (source !== undefined && item.source !== source) return null;
      if (from !== undefined && item.createdAt < from) return null;
      if (to !== undefined && item.createdAt > to) return null;
      const record = await itemRecord(ctx, item);
      const kept =
        (args.needsOwner === undefined || record.needsOwner === args.needsOwner) &&
        (kind === undefined || record.kind === kind) &&
        (outcome === undefined || record.outcome === outcome) &&
        (q === undefined || matchesSearch(record, q));
      return kept
        ? { ...record, createdDate: dateOnlyForInstant(new Date(item.createdAt), timeZone) }
        : null;
    };
    // A paged list shows an incident once, at its oldest member the filters keep, whatever
    // page reads it.
    const representatives = new Map<string, Promise<string | undefined>>();
    const representative = (incidentId: Id<"incidents">) => {
      let chosen = representatives.get(incidentId);
      if (!chosen) {
        chosen = (async () => {
          const members = (await incidentMembers(ctx, incidentId)).sort(
            (a, b) => a.createdAt - b.createdAt || a._id.localeCompare(b._id),
          );
          for (const member of members) if (await filtered(member)) return String(member._id);
          return undefined;
        })();
        representatives.set(incidentId, chosen);
      }
      return chosen;
    };
    const matches = async (item: Doc<"items">) => {
      const record = await filtered(item);
      if (collapse && record && item.incidentId) {
        return (await representative(item.incidentId)) === record.id ? record : null;
      }
      return record;
    };
    // ponytail: counts up to DAY_COUNT_READ_LIMIT items per listed day; keep a per-day
    // counter if a day ever holds more.
    const dayCounts = async (records: { createdDate: string }[]) => {
      const days: { date: string; count: number }[] = [];
      for (const date of new Set(records.map((record) => record.createdDate))) {
        const window = resolveRoundupWindow(date, date, timeZone);
        const created = await ctx.db
          .query("items")
          .withIndex("by_createdAt", (q) =>
            q.gte("createdAt", window.fromTimestamp).lte("createdAt", window.toTimestamp),
          )
          .take(DAY_COUNT_READ_LIMIT);
        let count = 0;
        for (const item of created) if (await matches(item)) count += 1;
        days.push({ date, count });
      }
      return days;
    };

    // An alert has one item, so this filter reads it alone.
    if (args.alertId !== undefined) {
      const alertId = ctx.db.normalizeId("alerts", args.alertId);
      const item = alertId
        ? await ctx.db
            .query("items")
            .withIndex("by_alertId", (q) => q.eq("alertId", alertId))
            .first()
        : null;
      const record = item ? await matches(item) : null;
      const items = record ? [record] : [];
      return { items, days: await dayCounts(items), nextCursor: undefined };
    }

    if (args.needsOwner && state !== "open") return { items: [], days: [], nextCursor: undefined };

    // ponytail: the range builder's types change after each bound; `any` keeps one helper.
    const createdAtRange = (q: any) => {
      let range = q;
      if (from !== undefined) range = range.gte("createdAt", from);
      if (to !== undefined) range = range.lte("createdAt", to);
      return range;
    };
    const items = ctx.db.query("items");
    const query = state
      ? items.withIndex("by_state_updatedAt", (q) => q.eq("state", state))
      : source
        ? items.withIndex("by_source_createdAt", (q) => createdAtRange(q.eq("source", source)))
        : items.withIndex("by_createdAt", (q) => createdAtRange(q));

    // One page reads at most `limit` items; filters checked after reading can leave it short.
    const page = await query
      .order("desc")
      .paginate({ cursor: args.cursor ?? null, numItems: args.limit });
    const records = [];
    for (const item of page.page) {
      const record = await matches(item);
      if (record) records.push(record);
    }
    return {
      items: records,
      days: await dayCounts(records),
      nextCursor: page.isDone ? undefined : page.continueCursor,
    };
  },
});

// One indexed read per source: each read jumps past every item of the source before it.
export async function itemSourceNames(ctx: QueryCtx) {
  const names: string[] = [];
  let next = await ctx.db.query("items").withIndex("by_source_createdAt").first();
  while (next) {
    const last = next.source;
    names.push(last);
    next = await ctx.db
      .query("items")
      .withIndex("by_source_createdAt", (q) => q.gt("source", last))
      .first();
  }
  return names;
}

export const sources = internalQuery({
  args: {},
  handler: async (ctx) => await itemSourceNames(ctx),
});

// Each state the inbox reads stops at this many items, so a producer that floods items
// cannot make the owner's inbox fail.
const INBOX_READ_LIMIT = 500;

export const inbox = internalQuery({
  args: {},
  handler: async (ctx) => {
    const byState = (state: ItemState) =>
      ctx.db
        .query("items")
        .withIndex("by_state_updatedAt", (q) => q.eq("state", state))
        .order("desc")
        .take(INBOX_READ_LIMIT);
    const active = [...(await byState("open")), ...(await byState("acked"))].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
    const needsYou: ItemRecord[] = [];
    const withHermes: ItemRecord[] = [];
    for (const item of active) {
      // A report the owner has read is done; an alert stays listed until it recovers.
      if (item.state === "acked" && !item.alertId && !awaitsResponse(item)) continue;
      const record = await itemRecord(ctx, item);
      if (!record.needsOwner && (record.brief.kind === "deployment" || item.message)) continue;
      (record.needsOwner ? needsYou : withHermes).push(record);
    }

    const snoozed = await ctx.db
      .query("items")
      .withIndex("by_state_snoozedUntil", (q) => q.eq("state", "snoozed"))
      .take(INBOX_READ_LIMIT);
    const upcoming: ItemRecord[] = [];
    for (const item of snoozed) upcoming.push(await itemRecord(ctx, item));
    // An incident's row goes to the first section one of its members is in.
    const seen = new Set<string>();
    return {
      needsYou: oneRecordPerIncident(needsYou, seen),
      withHermes: oneRecordPerIncident(withHermes, seen),
      upcoming: oneRecordPerIncident(upcoming, seen),
      ...(await ownerNotificationState(ctx)),
    };
  },
});

export const get = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("items", args.id);
    const item = id ? await ctx.db.get(id) : null;
    if (!item) return null;
    const events = await ctx.db
      .query("itemEvents")
      .withIndex("by_item_at", (q) => q.eq("itemId", item._id))
      .collect();
    const fixes = item.alertId ? await fixesForAlert(ctx, item.alertId) : [];
    const alert = item.alertId ? await ctx.db.get(item.alertId) : null;
    return {
      item: await itemRecord(ctx, item),
      events: events.map(eventRecord),
      fixes,
      priorOccurrences: alert ? await findPriorOccurrences(ctx, alert) : undefined,
    };
  },
});

// What an item's metric graph draws from: its alert's expression and firing interval. `null`
// when there is no such item; `alert: null` when it has no alert.
export const graphAlert = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("items", args.id);
    const item = id ? await ctx.db.get(id) : null;
    if (!item) return null;
    const alert = item.alertId ? await ctx.db.get(item.alertId) : null;
    if (!alert) return { alert: null };
    return {
      alert: {
        generatorURL: alert.generatorURL,
        memoryNode: memoryNode(alert.alertname, alert.node),
        labels: alert.labels,
        firedAt: alert.startsAt ?? alert.timestamp,
        resolvedAt: alert.status === "resolved" ? (alert.resolvedAt ?? alert.endsAt) : undefined,
      },
    };
  },
});

const BACKFILL_PAGE_SIZE = 100;
// The committed generated api predates this module; Convex resolves it by name.
const backfillAlertItemsRef = makeFunctionReference<
  "mutation",
  { cursor?: string | null },
  { created: number; isDone: boolean }
>("items:backfillAlertItems");

// Creates the item for every alert that has none, one page per run. Safe to run again.
export const backfillAlertItems = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("alerts")
      .paginate({ cursor: args.cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    let created = 0;
    for (const alert of page.page) {
      if (await itemForAlert(ctx, alert._id)) continue;
      await syncAlertItem(ctx, alert._id, {
        actor: "backfill",
        notify: false,
        now: alert.resolvedAt ?? alert.lastReceivedAt ?? alert.timestamp,
      });
      created += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, backfillAlertItemsRef, {
        cursor: page.continueCursor,
      });
    }
    return { created, isDone: page.isDone };
  },
});
