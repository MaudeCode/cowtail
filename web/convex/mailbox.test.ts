import {
  itemCreateResponseSchema,
  itemGetResponseSchema,
  mailboxMessageResponseSchema,
  mailboxPageResponseSchema,
} from "@maudecode/cowtail-protocol";
import { makeFunctionReference } from "convex/server";
import type { Id } from "./_generated/dataModel";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  type Backend,
  alertFields,
  newBackendWithSources,
  request,
  rows,
  seedSession,
  stubEnv,
} from "../test/convexHarness";
import { insertAlert, patchAlert } from "./alerts";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const SERVICE = "service-token";
const WORKER = "worker-token";
const OWNER = "owner-user";

const createOrCoalesceForAlert = makeFunctionReference<
  "mutation",
  {
    alertId: Id<"alerts">;
    sourceEventId: Id<"alertmanagerEvents">;
    fingerprint: string;
    dedupeKey: string;
    alertStatus: string;
    severity: string;
    now: number;
  }
>("investigationJobs:createOrCoalesceForAlert");

const readHandledMessages = makeFunctionReference<
  "mutation",
  { cursor?: string | null },
  { read: number; isDone: boolean }
>("mailbox:readHandledMessages");

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  stubEnv({
    PUSH_API_BEARER_TOKEN: SERVICE,
    COWTAIL_WORKER_TOKEN: WORKER,
    COWTAIL_OWNER_USER_ID: OWNER,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const sessions = new WeakMap<Backend, Promise<string>>();
function owner(t: Backend) {
  if (!sessions.has(t)) sessions.set(t, seedSession(t, OWNER));
  return sessions.get(t)!;
}

async function createItem(t: Backend, title: string) {
  const response = await request(t, "/api/items", {
    method: "POST",
    bearer: SERVICE,
    body: { source: "hermes", kind: "fyi", urgency: "whenever", title },
  });
  return itemCreateResponseSchema.parse(response.json).id;
}

async function inbox(t: Backend) {
  const response = await request(t, "/api/me/messages", { bearer: await owner(t) });
  return mailboxPageResponseSchema.parse(response.json);
}

async function messageFor(t: Backend, itemId: string) {
  return (await inbox(t)).messages.find((message) => message.itemId === itemId)!;
}

async function ownerAction(t: Backend, itemId: string, type: "ack" | "read" | "snooze") {
  const response = await request(t, `/api/me/items/${itemId}/actions`, {
    method: "POST",
    bearer: await owner(t),
    body: type === "snooze" ? { type, until: NOW + 3_600_000 } : { type },
  });
  expect(response.status).toBe(200);
}

async function markRead(t: Backend, messageId: string, read: boolean) {
  const response = await request(t, `/api/me/messages/${messageId}/read`, {
    method: "PUT",
    bearer: await owner(t),
    body: { read },
  });
  expect(response.status).toBe(200);
}

describe("a message's item status", () => {
  test("a message shows the last three earlier messages from this account and sender", async () => {
    const t = await newBackendWithSources("cron");
    const id = await t.run(async (ctx) => {
      const insert = (title: string, receivedAt: number, userId = OWNER, source = "manual") =>
        ctx.db.insert("mailboxMessages", {
          title,
          body: "Text",
          receivedAt,
          userId,
          source,
          read: true,
        });
      for (const at of [1, 2, 3, 4]) await insert(String(at), at);
      await insert("Other account", 5, "reader");
      await insert("Other sender", 6, OWNER, "hermes");
      await insert("Later", 8);
      return insert("Opened", 7);
    });
    const detail = await request(t, `/api/me/messages/${id}`, { bearer: await owner(t) });
    expect(detail.json).toMatchObject({
      message: { earlier: [{ title: "4" }, { title: "3" }, { title: "2" }] },
    });
  });

  test("follows its item's standing, even for an alert fixed while its item stays open", async () => {
    const t = await newBackendWithSources("cron");
    await t.run((ctx) =>
      insertAlert(ctx, alertFields({ outcome: "fixed" }), { actor: "test", now: NOW }),
    );
    const [item] = await rows(t, "items");
    const itemResponse = await request(t, `/api/items/${item._id}`, { bearer: SERVICE });
    expect(itemGetResponseSchema.parse(itemResponse.json).item.standing).toBe("open");

    const message = await messageFor(t, item._id);
    expect(message.itemStatus).toBe("in_progress");
    const detail = await request(t, `/api/me/messages/${message.id}`, {
      bearer: await owner(t),
    });
    expect(mailboxMessageResponseSchema.parse(detail.json).message.itemStatus).toBe("in_progress");
  });

  test("is absent for a message with no item", async () => {
    const t = await newBackendWithSources("cron");
    await request(t, "/api/push/send", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER, source: "hermes", title: "Notice", body: "Text" },
    });
    const [message] = (await inbox(t)).messages;
    expect(message).not.toHaveProperty("itemStatus");
  });
});

describe("handled items", () => {
  test("read their unread message and lower the badge in the same write", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, "Backup finished");
    expect((await inbox(t)).badge).toBe(1);

    await ownerAction(t, id, "ack");

    const page = await inbox(t);
    expect(page.badge).toBe(0);
    expect(page.messages[0]).toMatchObject({ itemId: id, unread: false, itemStatus: "handled" });
  });

  test("leave a message that was already read as it is", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, "Backup finished");
    await markRead(t, (await messageFor(t, id)).id, true);

    await ownerAction(t, id, "ack");

    const page = await inbox(t);
    expect(page.badge).toBe(0);
    expect(page.messages[0]).toMatchObject({ unread: false });
  });

  test("keep a message the owner marks unread afterwards unread", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, "Backup finished");
    await ownerAction(t, id, "ack");
    await markRead(t, (await messageFor(t, id)).id, false);

    const resolved = await request(t, `/api/items/${id}/events`, {
      method: "POST",
      bearer: SERVICE,
      body: { type: "state_changed", to: "resolved" },
    });
    expect(resolved.status).toBe(200);

    const page = await inbox(t);
    expect(page.badge).toBe(1);
    expect(page.messages[0]).toMatchObject({ unread: true, itemStatus: "handled" });
  });

  test("read the message again when an investigation starts and its alert is then fixed", async () => {
    const t = await newBackendWithSources("cron");
    const writer = { actor: "test", now: NOW };
    const { alertId, eventId } = await t.run(async (ctx) => ({
      alertId: await insertAlert(ctx, alertFields(), writer),
      eventId: await ctx.db.insert("alertmanagerEvents", {
        receivedAt: NOW,
        source: "alertmanager",
        status: "firing",
        groupLabels: {},
        commonLabels: {},
        commonAnnotations: {},
        rawPayload: {},
        payloadHash: "hash",
        createdAlertIds: [],
        createdJobIds: [],
        ingestStatus: "normalized",
      }),
    }));
    const [item] = await rows(t, "items");
    await ownerAction(t, item._id, "ack");
    await markRead(t, (await messageFor(t, item._id)).id, false);

    await t.mutation(createOrCoalesceForAlert, {
      alertId,
      sourceEventId: eventId,
      fingerprint: "fingerprint-1",
      dedupeKey: "dedupe-1",
      alertStatus: "firing",
      severity: "warning",
      now: NOW,
    });
    expect((await messageFor(t, item._id)).itemStatus).toBe("in_progress");
    await t.run((ctx) =>
      patchAlert(ctx, alertId, { status: "resolved", outcome: "fixed" }, writer),
    );

    const page = await inbox(t);
    expect(page.badge).toBe(0);
    expect(page.messages[0]).toMatchObject({ unread: false, itemStatus: "handled" });
  });

  test("read the message again when the item reopens and is handled again", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, "Backup finished");
    await ownerAction(t, id, "snooze");
    await ownerAction(t, id, "ack");
    expect((await inbox(t)).badge).toBe(0);
    await markRead(t, (await messageFor(t, id)).id, false);
    await ownerAction(t, id, "snooze");
    expect((await messageFor(t, id)).unread).toBe(true);

    await ownerAction(t, id, "ack");

    expect((await inbox(t)).badge).toBe(0);
  });
});

describe("reading a message", () => {
  const createWith = async (t: Backend, body: Record<string, unknown>) => {
    const response = await request(t, "/api/items", {
      method: "POST",
      bearer: WORKER,
      body: { source: "hermes", kind: "failure", urgency: "now", title: "Job failed", ...body },
    });
    return itemCreateResponseSchema.parse(response.json).id;
  };
  const item = async (t: Backend, id: string) => {
    const response = await request(t, `/api/items/${id}`, { bearer: SERVICE });
    return itemGetResponseSchema.parse(response.json).item;
  };
  const readAll = async (t: Backend) => {
    const response = await request(t, "/api/me/messages/read", {
      method: "PUT",
      bearer: await owner(t),
      body: { before: Date.now() },
    });
    expect(response.status).toBe(200);
  };

  test.each([
    [
      "one message",
      async (t: Backend, id: string) => markRead(t, (await messageFor(t, id)).id, true),
    ],
    ["every message", (t: Backend) => readAll(t)],
    ["its item", (t: Backend, id: string) => ownerAction(t, id, "read")],
  ])("clears a report nobody waits on, read through %s", async (_, read) => {
    const t = await newBackendWithSources("cron");
    const id = await createWith(t, {});
    expect(await item(t, id)).toMatchObject({ standing: "needs-owner", needsOwner: true });

    await read(t, id);

    expect(await item(t, id)).toMatchObject({
      state: "acked",
      standing: "read",
      needsOwner: false,
      availableActions: [{ type: "snooze" }],
    });
    const page = await inbox(t);
    expect(page.badge).toBe(0);
    expect(page.messages[0]).toMatchObject({ unread: false, itemStatus: "handled" });
  });

  test.each([
    ["an approval", { kind: "approval", actions: [{ type: "approve" }, { type: "deny" }] }],
    ["a failure its sender wants confirmed", { actions: [{ type: "ack" }], replyTo: { job: "1" } }],
  ])("leaves %s open until the owner responds", async (_, body) => {
    const t = await newBackendWithSources("cron");
    const id = await createWith(t, body);

    await markRead(t, (await messageFor(t, id)).id, true);

    expect(await item(t, id)).toMatchObject({ state: "open", needsOwner: true });
    expect((await item(t, id)).availableActions).toContainEqual({ type: "ack" });
    expect(await messageFor(t, id)).toMatchObject({ unread: false, itemStatus: "needs_you" });
  });

  test("clears an alert only once Hermes needs the owner, and a new investigation reopens it", async () => {
    const t = await newBackendWithSources("cron");
    const writer = { actor: "test", now: NOW };
    const alertId = await t.run((ctx) => insertAlert(ctx, alertFields(), writer));
    const id = (await rows(t, "items"))[0]._id;
    const readMessage = async () => markRead(t, (await messageFor(t, id)).id, true);

    // Hermes is still on it: only the message is read.
    await readMessage();
    expect(await item(t, id)).toMatchObject({ state: "open", needsOwner: false });

    // Its finding is news.
    await t.run((ctx) => patchAlert(ctx, alertId, { outcome: "escalated" }, writer));
    expect(await messageFor(t, id)).toMatchObject({ unread: true, itemStatus: "needs_you" });
    await readMessage();
    expect(await item(t, id)).toMatchObject({ state: "acked", standing: "read" });

    await t.run((ctx) => patchAlert(ctx, alertId, { outcome: "recorded" }, writer));
    expect(await item(t, id)).toMatchObject({ state: "open", needsOwner: false });
    await t.run((ctx) => patchAlert(ctx, alertId, { outcome: "escalated" }, writer));
    expect(await item(t, id)).toMatchObject({ state: "open", needsOwner: true });
    expect((await inbox(t)).badge).toBe(1);
  });

  test("clears an item back from a snooze, which returns it unread", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createWith(t, {});
    await markRead(t, (await messageFor(t, id)).id, true);
    await ownerAction(t, id, "snooze");
    const unsnooze = await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await owner(t),
      body: { type: "unsnooze" },
    });
    expect(unsnooze.status).toBe(200);
    expect(await messageFor(t, id)).toMatchObject({ unread: true, itemStatus: "needs_you" });

    await markRead(t, (await messageFor(t, id)).id, true);

    expect((await item(t, id)).state).toBe("acked");
  });
});

describe("the handled-message backfill", () => {
  test("reads messages whose item was handled and clears items whose message was read, once", async () => {
    const t = await newBackendWithSources("cron");
    const handled = await createItem(t, "Backup finished");
    const open = await createItem(t, "Disk filling");
    const readOpen = await createItem(t, "Release finished");
    await ownerAction(t, handled, "ack");
    // The state from before items read their messages: handled, yet unread and counted.
    await t.run(async (ctx) => {
      const item = (await ctx.db.get(ctx.db.normalizeId("items", handled)!))!;
      await ctx.db.patch(item.mailboxId!, { read: false, itemHandled: undefined });
      const account = (await ctx.db.query("mailboxAccounts").first())!;
      const read = (await ctx.db.get(ctx.db.normalizeId("items", readOpen)!))!;
      await ctx.db.patch(read.mailboxId!, { read: true });
      await ctx.db.patch(account._id, { unread: account.unread });
    });
    expect((await inbox(t)).badge).toBe(2);

    expect(await t.mutation(readHandledMessages, {})).toEqual({ read: 1, isDone: true });
    const page = await inbox(t);
    expect(page.badge).toBe(1);
    expect((await messageFor(t, handled)).unread).toBe(false);
    expect(await messageFor(t, open)).toMatchObject({ unread: true, itemStatus: "in_progress" });
    expect(await messageFor(t, readOpen)).toMatchObject({ itemStatus: "handled" });

    const before = await rows(t, "mailboxMessages");
    expect(await t.mutation(readHandledMessages, {})).toEqual({ read: 0, isDone: true });
    expect(await rows(t, "mailboxMessages")).toEqual(before);
    expect((await inbox(t)).badge).toBe(1);
  });
});

test("alert mail shows the readable rule name and omits unrelated sender history", async () => {
  const t = await newBackendWithSources("cron");
  await t.run(async (ctx) => {
    await insertAlert(ctx, alertFields({ timestamp: NOW - 1 }), { actor: "test", now: NOW - 1 });
    await insertAlert(
      ctx,
      alertFields({ timestamp: NOW, alertname: "NodeMemoryPressure", node: "node-2" }),
      { actor: "test", now: NOW },
    );
  });
  const message = (await inbox(t)).messages[0];
  expect(message).toMatchObject({
    receivedDate: "2026-12-03",
    title: "High memory usage on node-2",
  });
  const detail = await request(t, `/api/me/messages/${message.id}`, { bearer: await owner(t) });
  expect(mailboxMessageResponseSchema.parse(detail.json).message.earlier).toEqual([]);
});

test("a repeated firing updates one read receipt and recovery moves it out of active work", async () => {
  const t = await newBackendWithSources("cron");
  const alert = await t.run((ctx) =>
    insertAlert(
      ctx,
      alertFields({ timestamp: NOW, alertname: "NodeMemoryPressure", node: "node-2" }),
      { actor: "test", now: NOW },
    ),
  );
  const id = (await inbox(t)).messages[0].id;
  await markRead(t, id, true);
  await t.run((ctx) =>
    patchAlert(
      ctx,
      alert,
      { occurrenceCount: 3, summary: "94% used" },
      { actor: "test", now: NOW + 1 },
    ),
  );
  expect(await inbox(t)).toMatchObject({
    badge: 0,
    messages: [
      { id, unread: false, brief: { summary: "94% used", repeats: 3, lane: "following" } },
    ],
  });
  await t.run((ctx) =>
    patchAlert(
      ctx,
      alert,
      {
        status: "resolved",
        resolvedAt: NOW + 2,
        outcome: "self-resolved",
        summary: "Usage fell to 68%",
      },
      { actor: "test", now: NOW + 2 },
    ),
  );
  expect(await inbox(t)).toMatchObject({
    badge: 0,
    messages: [
      {
        id,
        unread: false,
        brief: { result: "recovered", summary: "Recovered · Usage fell to 68%" },
      },
    ],
    highlights: [{ lane: "settled", ids: [id] }],
  });
});
