import {
  itemCreateResponseSchema,
  itemGetResponseSchema,
  maintenanceWindowResponseSchema,
  itemSyncPushDataSchema,
  notificationPreferencesResponseSchema,
} from "@maudecode/cowtail-protocol";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  type Backend,
  advance,
  newBackendWithSources,
  request,
  rows,
  seedSession,
  stubEnv,
} from "../test/convexHarness";
import { ITEM_SYNC_WINDOW_MS } from "./items";

// The APNs transport is the existing /api/push/send path; these tests watch what reaches it.
const sendPushToUser = vi.hoisted(() =>
  vi.fn(async (_ctx: unknown, args: { userId: string }) => ({
    ok: true,
    userId: args.userId,
    sent: 1,
    failed: 0,
    skipped: 0,
    results: [],
  })),
);
vi.mock("./pushDelivery", () => ({ sendPushToUser }));

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const MINUTE = 60_000;
const SERVICE = "service-token";
const OWNER = "owner-user";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  stubEnv({
    PUSH_API_BEARER_TOKEN: SERVICE,
    COWTAIL_ALERTMANAGER_WEBHOOK_TOKEN: "alertmanager-token",
    COWTAIL_OWNER_USER_ID: OWNER,
  });
  sendPushToUser.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function createItem(t: Backend, body: Record<string, unknown>) {
  const response = await request(t, "/api/items", {
    method: "POST",
    bearer: SERVICE,
    body: { source: "hermes", kind: "fyi", title: "Item", ...body },
  });
  expect(response.status).toBe(200);
  // Runs the delivery the create scheduled. convex-test can set a `runAfter(0)` timer a
  // fraction of a millisecond ahead, which a zero-length advance never fires.
  await advance(t, 1);
  return itemCreateResponseSchema.parse(response.json).id;
}

async function getItem(t: Backend, id: string) {
  const response = await request(t, `/api/items/${id}`, { bearer: SERVICE });
  return itemGetResponseSchema.parse(response.json);
}

async function decisions(t: Backend, id: string) {
  return (await getItem(t, id)).events
    .filter((event) => event.type === "notified")
    .map((event) => event.payload);
}

const sessions = new WeakMap<Backend, Promise<string>>();
function ownerSession(t: Backend) {
  if (!sessions.has(t)) sessions.set(t, seedSession(t, OWNER));
  return sessions.get(t)!;
}

async function setPreferences(t: Backend, preferences: Record<string, unknown>) {
  const response = await request(t, "/api/me/notification-preferences", {
    method: "PUT",
    bearer: await ownerSession(t),
    body: preferences,
  });
  expect(response.status).toBe(200);
  return notificationPreferencesResponseSchema.parse(response.json).preferences;
}

// Background syncs leave through the same sender; alert pushes are the ones the owner sees.
const sent = () => sendPushToUser.mock.calls.map(([, args]) => args as Record<string, unknown>);
const alertPushes = () => sent().filter((args) => args.pushType !== "background");
const syncPushes = () => sent().filter((args) => args.pushType === "background");
const pushTitles = () => alertPushes().map((args) => args.title);

async function setSenderSwitch(
  t: Backend,
  field: "notificationsEnabled" | "allowUrgentWhileMuted" | "alertOnce",
  enabled: boolean,
  bearer?: string,
) {
  const res = await request(t, "/api/me/notification-preferences/services/hermes", {
    method: "PUT",
    bearer: bearer ?? (await ownerSession(t)),
    body: { field, enabled },
  });
  expect(res.status).toBe(200);
  return res.json;
}

// One firing Alertmanager alert, titled by its alertname and critical unless its labels say otherwise.
async function fire(t: Backend, alertname: string, labels: Record<string, string>) {
  const response = await request(t, "/api/alerts/webhook", {
    method: "POST",
    bearer: "alertmanager-token",
    body: {
      status: "firing",
      alerts: [
        {
          status: "firing",
          fingerprint: `fp-${alertname}`,
          startsAt: new Date(Date.now()).toISOString(),
          labels: { alertname, severity: "critical", ...labels },
          annotations: { description: alertname },
        },
      ],
    },
  });
  expect(response.status).toBe(200);
  await advance(t, 1);
}

async function backendWithUrgentRepeats() {
  const t = await newBackendWithSources("cron");
  await setSenderSwitch(t, "alertOnce", false);
  return t;
}

describe("item delivery", () => {
  test("the mailbox interleaves direct messages and items, and reading syncs its unread badge", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    await createItem(t, { urgency: "today", title: "Build finished", body: "First" });
    const direct = await request(t, "/api/push/send", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER, title: "Library", body: "Ready for pickup" },
    });
    const mid = (direct.json as { messageId: string }).messageId;
    const list = async (query = "") => {
      const res = await request(t, "/api/me/messages" + query, { bearer });
      expect(res.status).toBe(200);
      return res.json as {
        badge: number;
        messages: { id: string; title: string; unread: boolean }[];
        nextCursor?: string;
      };
    };
    const page = await list("?limit=1");
    expect(page.badge).toBe(2);
    expect(page.messages.map((m) => m.id)).toEqual([mid]);
    expect(page.nextCursor).toBeTruthy();
    expect(
      (await list("?limit=1&cursor=" + encodeURIComponent(page.nextCursor!))).messages.map(
        (m) => m.title,
      ),
    ).toEqual(["Build finished"]);
    const read = () =>
      request(t, `/api/me/messages/${mid}/read`, { method: "PUT", bearer, body: { read: true } });
    expect((await read()).json).toMatchObject({ badge: 1, message: { id: mid, unread: false } });
    expect((await read()).json).toMatchObject({ badge: 1 });
    expect(
      (await list("?unread=true&source=hermes&q=finished")).messages.map((m) => m.title),
    ).toEqual(["Build finished"]);
    await advance(t, 5 * MINUTE, { only: [] });
    expect(syncPushes()).toContainEqual(
      expect.objectContaining({
        data: { type: "item_sync", badge: 1, itemIds: [], readMessageIds: [mid] },
      }),
    );
    const unread = await request(t, `/api/me/messages/${mid}/read`, {
      method: "PUT",
      bearer,
      body: { read: false },
    });
    expect(unread.json).toMatchObject({ badge: 2, message: { id: mid, unread: true } });
  });

  test("marking all read reaches every unread message shown, in batches, and only the owner's", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    const before = NOW - MINUTE;
    // More unread than one transaction takes, one from another sender, one that arrived after
    // the owner's list was read, and another user's.
    const unread = (userId: string, source: string, receivedAt: number) => ({
      userId,
      source,
      receivedAt,
      read: false,
      title: "Unread",
      body: "Text",
    });
    const [oldest, newest, later, others] = await t.run(async (ctx) => {
      const oldest = await ctx.db.insert("mailboxMessages", unread(OWNER, "cron", before - 200));
      for (let i = 1; i < 200; i++)
        await ctx.db.insert("mailboxMessages", unread(OWNER, "cron", before - i));
      const newest = await ctx.db.insert("mailboxMessages", unread(OWNER, "cron", before));
      await ctx.db.insert("mailboxMessages", unread(OWNER, "hermes", before));
      const later = await ctx.db.insert("mailboxMessages", unread(OWNER, "cron", before + 1));
      const others = await ctx.db.insert("mailboxMessages", unread("someone-else", "cron", 1));
      for (const [userId, count] of [
        [OWNER, 203],
        ["someone-else", 1],
      ] as const)
        await ctx.db.insert("mailboxAccounts", {
          userId,
          unread: count,
          active: true,
          historyComplete: true,
        });
      return [oldest, newest, later, others];
    });
    const send = async (method: string, path: string, body?: Record<string, unknown>) => {
      const res = await request(t, path, { method, bearer, body });
      expect(res.status).toBe(200);
      return res.json;
    };
    const readAll = (body: Record<string, unknown>) => send("PUT", "/api/me/messages/read", body);
    expect(await readAll({ source: "hermes", before })).toEqual({
      ok: true,
      badge: 202,
      changed: 1,
    });
    expect(await readAll({ source: "hermes", before })).toEqual({
      ok: true,
      badge: 202,
      changed: 0,
    });
    expect(await send("GET", "/api/me/messages?source=hermes")).not.toHaveProperty("readAll");
    expect(await readAll({ before })).toEqual({ ok: true, badge: 2, changed: 200 });
    // Marked unread while the rest is still to come, one already read and one the next batch
    // would take: the next batch leaves both alone.
    await send("PUT", `/api/me/messages/${oldest}/read`, { read: false });
    await send("PUT", `/api/me/messages/${newest}/read`, { read: false });
    await advance(t, 1, { only: [] });
    expect(await send("GET", "/api/me/messages?unread=true")).toMatchObject({
      badge: 3,
      messages: [{ id: later }, { id: newest }, { id: oldest }],
      readAll: { before: before + 1 },
    });
    expect(await t.run(async (ctx) => (await ctx.db.get(others))?.read)).toBe(false);
  });

  test("legacy items and direct messages become dated read history without inflating the badge", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    const id = await t.run(async (ctx) => {
      const legacy = await ctx.db.insert("items", {
        source: "manual",
        title: "Original notice",
        body: "",
        kind: "fyi",
        urgency: "today",
        state: "acked",
        links: [],
        context: {},
        actions: [],
        occurrenceCount: 1,
        createdAt: 100,
        updatedAt: 200,
      });
      for (let i = 0; i < 9; i++)
        await ctx.db.insert("mailboxMessages", {
          userId: OWNER,
          source: "manual",
          title: `Direct ${i}`,
          body: "Text",
        });
      return legacy;
    });
    const detail = await request(t, `/api/me/messages/${id}`, { bearer });
    expect(detail.json).toMatchObject({
      message: { title: "Original notice", receivedAt: 100, unread: false, itemId: id },
    });
    const load = () => request(t, "/api/me/messages", { bearer });
    expect((await load()).json).toMatchObject({ historyPending: true });
    await advance(t, 1, { only: [] });
    const page = (await load()).json as {
      badge: number;
      historyPending: boolean;
      messages: { title: string }[];
    };
    expect(page).toMatchObject({ badge: 0, historyPending: false });
    expect(page.messages).toHaveLength(10);
    expect(page.messages.at(-1)?.title).toBe("Original notice");
  });

  test("a batch opens the messages it actually announced after an item is handled", async () => {
    const t = await newBackendWithSources("cron");
    const first = await createItem(t, { urgency: "today", title: "First" });
    await createItem(t, { urgency: "today", title: "Second" });
    await advance(t, 5 * MINUTE);
    const batchId = (alertPushes()[0]?.data as { batchId?: string })?.batchId;
    expect(batchId).toEqual(expect.any(String));
    const bearer = await ownerSession(t);
    await request(t, `/api/me/items/${first}/actions`, {
      method: "POST",
      bearer,
      body: { type: "ack" },
    });
    const batch = await request(t, `/api/me/messages/batches/${batchId}`, { bearer });
    expect(batch.json).toMatchObject({ messages: [{ title: "First" }, { title: "Second" }] });
  });

  test("undoing a quick mute cannot overwrite a subsequent settings edit", async () => {
    const t = await newBackendWithSources();
    const bearer = await ownerSession(t);
    const path = "/api/me/notification-preferences/services/hermes";
    const mute = (await setSenderSwitch(t, "notificationsEnabled", false, bearer)) as {
      service: { revision: number };
    };
    await setSenderSwitch(t, "allowUrgentWhileMuted", false, bearer);
    const undo = await request(t, path, {
      method: "PUT",
      bearer,
      body: {
        field: "notificationsEnabled",
        enabled: true,
        expectedRevision: mute.service.revision,
      },
    });
    expect(undo.status).toBe(409);
    const filtered = await request(
      t,
      "/api/me/notification-preferences/services?mode=muted&q=Herm",
      { bearer },
    );
    expect(filtered.json).toMatchObject({ services: [{ slug: "hermes", mode: "muted" }] });
  });

  test("a service mute filters a pending mixed batch and checks the urgent exception again on repeat", async () => {
    const t = await backendWithUrgentRepeats();
    const settings = await request(t, "/api/me/notification-preferences/services", {
      bearer: await ownerSession(t),
    });
    expect(settings.status).toBe(200);
    expect(settings.json).toMatchObject({
      services: expect.arrayContaining([
        expect.objectContaining({
          slug: "hermes",
          notificationsEnabled: true,
          allowUrgentWhileMuted: true,
          mode: "all",
        }),
      ]),
    });
    await createItem(t, { urgency: "today", title: "Held" });
    await createItem(t, { source: "manual", urgency: "today", title: "Visible" });
    await setSenderSwitch(t, "notificationsEnabled", false);
    await advance(t, 5 * MINUTE);
    expect(pushTitles()).toEqual(["Visible"]);
    const urgent = await createItem(t, { urgency: "now", title: "Urgent" });
    expect(pushTitles()).toEqual(["Visible", "Urgent"]);
    await setSenderSwitch(t, "allowUrgentWhileMuted", false);
    await advance(t, 10 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Visible", "Urgent"]);
    expect((await decisions(t, urgent)).at(-1)).toMatchObject({
      decision: "skipped",
      why: "source_muted",
    });
  });

  test("a muted sender's scheduled reminder stays quiet while an owner's snooze rings once", async () => {
    const t = await newBackendWithSources("cron");
    const ownerItem = await createItem(t, { urgency: "whenever", title: "Requested" });
    const action = await request(t, `/api/me/items/${ownerItem}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "snooze", until: NOW + 60 * MINUTE },
    });
    expect(action.status).toBe(200);
    await createItem(t, { urgency: "today", title: "Scheduled", remindAt: NOW + 60 * MINUTE });
    await setSenderSwitch(t, "notificationsEnabled", false);
    await advance(t, 61 * MINUTE, { only: ["return snoozed items whose time has come"] });
    expect(pushTitles()).toEqual(["Requested"]);
  });

  test("direct pushes follow the addressed account's sender switches and retain suppressed messages", async () => {
    const t = await newBackendWithSources("cron");
    const reader = await seedSession(t, "reader");
    await setSenderSwitch(t, "notificationsEnabled", false, reader);
    const send = async (userId: string, priority: "normal" | "urgent") => {
      const res = await request(t, "/api/push/send", {
        method: "POST",
        bearer: SERVICE,
        body: { userId, priority, source: "hermes", title: "Notice", body: "Text" },
      });
      expect(res.status).toBe(200);
      return res.json as { sent: number; messageId: string };
    };
    const quiet = await send("reader", "normal");
    expect(quiet.sent).toBe(0);
    expect(
      (await request(t, `/api/me/messages/${quiet.messageId}`, { bearer: reader })).status,
    ).toBe(200);
    expect((await send("reader", "urgent")).sent).toBe(1);
    await setSenderSwitch(t, "allowUrgentWhileMuted", false, reader);
    expect((await send("reader", "urgent")).sent).toBe(0);
    expect((await send(OWNER, "normal")).sent).toBe(1);
    expect(alertPushes().map((p) => p.userId)).toEqual(["reader", OWNER]);
  });

  test("quiet hours bundle only still-unread direct messages for the addressed account", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    await setPreferences(t, {
      quietHours: { start: "22:00", end: "07:25", timeZone: "America/New_York" },
    });
    const send = async (title: string, source = "manual", userId = OWNER, priority = "normal") => {
      const res = await request(t, "/api/push/send", {
        method: "POST",
        bearer: SERVICE,
        body: { userId, priority, source, title, body: "Text", idempotencyKey: title },
      });
      expect(res.status).toBe(200);
      return (res.json as { messageId: string }).messageId;
    };
    const read = await send("Already seen");
    await send("Muted later", "hermes");
    const first = await send("Backup");
    expect(await send("Backup")).toBe(first);
    const second = await send("Deploy");
    await send("Another account", "manual", "reader");
    await send("Critical", "manual", OWNER, "urgent");
    expect(pushTitles()).toEqual(["Another account", "Critical"]);
    await setSenderSwitch(t, "notificationsEnabled", false);
    await request(t, `/api/me/messages/${read}/read`, {
      method: "PUT",
      bearer,
      body: { read: true },
    });
    await advance(t, 26 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Another account", "Critical", "2 new messages"]);
    expect(alertPushes()[2].body).toBe("Manual · Backup\nManual · Deploy");
    const { batchId } = alertPushes()[2].data as { batchId: string };
    const batch = await request(t, `/api/me/messages/batches/${batchId}`, { bearer });
    expect(batch.json).toMatchObject({ messages: [{ id: first }, { id: second }] });
    expect((await request(t, `/api/me/messages/${first}`, { bearer })).json).toMatchObject({
      message: { delivery: { outcome: "sent" } },
    });
  });

  test("Needs you finds an already read approval and never offers a wider mark-all", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    const id = await createItem(t, {
      kind: "approval",
      urgency: "now",
      title: "Restart?",
      actions: [{ type: "approve" }, { type: "deny" }],
    });
    await request(t, `/api/me/messages/${id}/read`, {
      method: "PUT",
      bearer,
      body: { read: true },
    });
    await createItem(t, { urgency: "today", title: "FYI" });
    const list = () => request(t, "/api/me/messages?status=needs_you", { bearer });
    const page = (await list()).json;
    expect(page).toMatchObject({ badge: 1, messages: [{ itemId: id, unread: false }] });
    expect(page).not.toHaveProperty("readAll");
    await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer,
      body: { type: "ack" },
    });
    expect((await list()).json).toMatchObject({ messages: [] });
  });

  test("the notification mute reads only the recipient's message and respects an existing longer mute", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    const send = async (title: string) => {
      const reply = await request(t, "/api/push/send", {
        method: "POST",
        bearer: SERVICE,
        body: {
          userId: OWNER,
          source: "hermes",
          title,
          body: "Ready",
          data: { source: "cron" },
        },
      });
      return (reply.json as { messageId: string }).messageId;
    };
    const id = await send("First");
    const mute = (token: string) =>
      request(t, `/api/me/messages/${id}/read`, {
        method: "PUT",
        bearer: token,
        body: { read: true, muteSenderForHour: true },
      });
    expect((await mute(await seedSession(t, "reader"))).status).toBe(404);
    expect((await mute(bearer)).json).toMatchObject({ badge: 0, message: { id, unread: false } });
    await send("Held");
    expect(pushTitles()).toEqual(["First"]);
    await setSenderSwitch(t, "notificationsEnabled", false);
    await mute(bearer);
    await advance(t, 61 * MINUTE, { only: [] });
    await send("Still muted");
    expect(pushTitles()).toEqual(["First"]);
  });

  test("direct sends retain an account-owned message and a keyed retry reuses its delivery", async () => {
    const t = await newBackendWithSources("cron");
    const data = { messageId: "sender-message", url: "https://reports.example/one" };
    const body = {
      userId: "reader",
      source: "hermes",
      title: "Ready",
      body: "Report is ready",
      // Only an item's `open` action sets where a tap goes.
      data: { ...data, openUrl: "https://reports.example/two" },
      idempotencyKey: "report-1",
    };
    const send = () => request(t, "/api/push/send", { method: "POST", bearer: SERVICE, body });
    const first = await send();
    expect(first.status).toBe(200);
    const accepted = first.json as { messageId: string };
    expect(accepted.messageId).toEqual(expect.any(String));
    expect((await send()).json).toEqual(first.json);
    expect(alertPushes()).toHaveLength(1);
    expect(alertPushes()[0]).toMatchObject({
      userId: "reader",
      aps: { category: "MAILBOX", mutableContent: 1, threadId: "source:hermes" },
      data: { ...data, mailboxMessageId: accepted.messageId },
    });
    expect(alertPushes()[0].data?.openUrl).toBeUndefined();
    const url = `/api/me/messages/${accepted.messageId}`;
    const own = await request(t, url, { bearer: await seedSession(t, "reader") });
    expect(own.json).toMatchObject({
      message: {
        id: accepted.messageId,
        title: body.title,
        body: body.body,
        source: { slug: "hermes" },
        data: body.data,
      },
    });
    expect((await request(t, url, { bearer: await ownerSession(t) })).status).toBe(404);
  });

  test("a registered service sends a message once and retries retain its accepted ID", async () => {
    const t = await newBackendWithSources("cron");
    const registration = await request(t, "/api/sources", {
      method: "POST",
      bearer: SERVICE,
      body: { slug: "library", displayName: "Library" },
    });
    const bearer = (registration.json as { token: string }).token;
    const message = "Your hold is ready";
    const send = async (idempotencyKey?: string) => {
      const response = await request(t, "/api/messages", {
        method: "POST",
        bearer,
        body: { message, idempotencyKey },
      });
      expect(response.status).toBe(200);
      return (response.json as { id: string }).id;
    };
    const first = await send("hold-5");
    await advance(t, 1, { only: [] });
    expect(alertPushes()).toEqual([
      expect.objectContaining({
        title: "Library",
        body: message,
        data: expect.objectContaining({ itemId: first }),
        aps: expect.objectContaining({ interruptionLevel: "active", category: "MAILBOX" }),
      }),
    ]);
    const acknowledgement = await request(t, `/api/me/items/${first}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "ack" },
    });
    expect(acknowledgement.status).toBe(200);
    expect(await send("hold-5")).toBe(first);
    const second = await send();
    expect(second).not.toBe(first);
    expect((await getItem(t, second)).item).toMatchObject({ body: message, source: "library" });
    await advance(t, 60 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Library", "Library"]);
  });

  test("urgent alerts interrupt once by default", async () => {
    const t = await newBackendWithSources("cron");
    // The old default was persisted even when the owner only changed a mute.
    await t.run(async (ctx) => {
      await ctx.db.insert("serviceNotificationPreferences", {
        userId: OWNER,
        source: "hermes",
        notificationsEnabled: true,
        allowUrgentWhileMuted: true,
        alertOnce: false,
      });
    });
    await createItem(t, { urgency: "now", title: "Urgent" });
    await advance(t, 30 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Urgent"]);
  });

  test("reading stops opted-in retries and removes only the read member of a pending batch", async () => {
    const t = await backendWithUrgentRepeats();
    const bearer = await ownerSession(t);
    const urgent = await createItem(t, { urgency: "now", title: "Urgent" });
    const held = await createItem(t, { urgency: "today", title: "Held" });
    await createItem(t, { urgency: "today", title: "Still unread" });
    for (const id of [urgent, held]) {
      const result = await request(t, `/api/me/messages/${id}/read`, {
        method: "PUT",
        bearer,
        body: { read: true },
      });
      expect(result.status).toBe(200);
    }
    await advance(t, 10 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Urgent", "Still unread"]);
  });

  test("clearing a batch reads only its recipient's announced messages once", async () => {
    const t = await newBackendWithSources("cron");
    await createItem(t, { urgency: "today", title: "First" });
    await createItem(t, { urgency: "today", title: "Second" });
    await advance(t, 5 * MINUTE);
    const push = alertPushes()[0];
    expect(push.aps).toMatchObject({ category: "MAILBOX_BATCH" });
    const { batchId } = push.data as { batchId: string };
    await createItem(t, { urgency: "today", title: "Later" });
    const read = (bearer: string) =>
      request(t, `/api/me/messages/batches/${batchId}/read`, { method: "PUT", bearer });
    expect((await read(await seedSession(t, "other"))).status).toBe(404);
    const bearer = await ownerSession(t);
    expect((await read(bearer)).json).toMatchObject({ changed: 2, badge: 1 });
    expect((await read(bearer)).json).toMatchObject({ changed: 0, badge: 1 });
    await advance(t, 1_001, { only: [] });
    expect(syncPushes().at(-1)).toMatchObject({ data: { badge: 1, readBatchIds: [batchId] } });
  });

  test("with repeats enabled a now item pushes at once and again every 10 minutes, three more times at most", async () => {
    const t = await backendWithUrgentRepeats();
    const id = await createItem(t, { urgency: "now", title: "Restart ingress in edge?" });
    expect(alertPushes()).toHaveLength(1);
    expect(alertPushes()[0]).toMatchObject({
      userId: OWNER,
      title: "Restart ingress in edge?",
      aps: { interruptionLevel: "time-sensitive" },
    });

    for (let interval = 1; interval <= 6; interval++) {
      await advance(t, 10 * MINUTE, { only: [] });
      expect(alertPushes()).toHaveLength(1 + Math.min(interval, 3));
    }
    expect((await decisions(t, id)).map(({ decision, attempt }) => [decision, attempt])).toEqual([
      ["pushed", 0],
      ["pushed", 1],
      ["pushed", 2],
      ["pushed", 3],
    ]);
  });

  test("acking a now item stops its re-sends", async () => {
    const t = await backendWithUrgentRepeats();
    const id = await createItem(t, { urgency: "now" });
    await advance(t, 10 * MINUTE);
    expect(alertPushes()).toHaveLength(2);

    const ack = await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "ack" },
    });
    expect(ack.status).toBe(200);
    await advance(t, 60 * MINUTE, { only: [] });

    expect(alertPushes()).toHaveLength(2);
    expect((await decisions(t, id)).at(-1)).toMatchObject({
      trigger: "resend",
      decision: "skipped",
      why: "not_open",
    });
  });

  test("today items created within 5 minutes arrive as one push", async () => {
    const t = await newBackendWithSources("cron");
    const ids = [await createItem(t, { urgency: "today", title: "Backup verify failed" })];
    await advance(t, 2 * MINUTE);
    ids.push(await createItem(t, { urgency: "today", title: "Merge queue stalled" }));
    await advance(t, 2 * MINUTE);
    ids.push(await createItem(t, { urgency: "today", title: "Cert renews in 9 days" }));
    expect(alertPushes()).toEqual([]);

    await advance(t, MINUTE);
    expect(alertPushes()).toHaveLength(1);
    expect(alertPushes()[0]).toMatchObject({
      title: "3 new items",
      body: "Hermes · Backup verify failed\nHermes · Merge queue stalled\n+1 more",
      data: { type: "item_batch", count: 3 },
      aps: { interruptionLevel: "active" },
    });
    for (const id of ids) {
      expect((await decisions(t, id)).map(({ decision }) => decision)).toEqual([
        "batched",
        "pushed",
      ]);
    }

    // The window closed with its push; the next today item opens a new one.
    const late = await createItem(t, { urgency: "today", title: "Late" });
    await advance(t, 5 * MINUTE);
    expect(pushTitles()).toEqual(["3 new items", "Late"]);
    expect((await decisions(t, late)).map(({ decision }) => decision)).toEqual([
      "batched",
      "pushed",
    ]);
  });

  test("a whenever item never pushes", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "whenever" });
    await advance(t, 60 * MINUTE, { only: [] });

    expect(alertPushes()).toEqual([]);
    expect(await decisions(t, id)).toEqual([
      { trigger: "created", attempt: 0, decision: "skipped", why: "whenever" },
    ]);
  });

  test("quiet hours hold today pushes until they end, and never hold now pushes", async () => {
    const t = await newBackendWithSources("cron");
    // NOW is 07:00 in New York; quiet hours run to 07:25.
    await setPreferences(t, {
      quietHours: { start: "22:00", end: "07:25", timeZone: "America/New_York" },
    });

    const today = await createItem(t, { urgency: "today", title: "Held" });
    const now = await createItem(t, { urgency: "now", title: "Urgent" });
    expect(pushTitles()).toEqual(["Urgent"]);

    await advance(t, 5 * MINUTE);
    expect(pushTitles()).toEqual(["Urgent"]);
    expect((await decisions(t, today)).at(-1)).toMatchObject({
      decision: "held",
      why: "quiet_hours",
      until: NOW + 25 * MINUTE,
    });

    await advance(t, 20 * MINUTE);
    expect(pushTitles()).toEqual(["Urgent", "Held"]);
    expect((await decisions(t, now))[0]).toMatchObject({ decision: "pushed", attempt: 0 });
  });

  test("a repeat that raises urgency pushes the item", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "whenever", dedupeKey: "disk:osd-4" });
    expect(await createItem(t, { urgency: "now", dedupeKey: "disk:osd-4" })).toBe(id);

    expect((await getItem(t, id)).item.urgency).toBe("now");
    expect(alertPushes()).toHaveLength(1);
    expect((await decisions(t, id)).map(({ trigger, decision }) => [trigger, decision])).toEqual([
      ["created", "skipped"],
      ["urgency_raised", "pushed"],
    ]);
  });

  test("urgency overrides set the stored urgency when an item is created", async () => {
    const t = await newBackendWithSources("cron");
    await setPreferences(t, { urgencyOverrides: { cron: "whenever", "hermes:question": "now" } });

    const cron = await createItem(t, { source: "cron", kind: "failure", urgency: "now" });
    const question = await createItem(t, { kind: "question", urgency: "whenever" });
    const fyi = await createItem(t, { kind: "fyi", urgency: "today" });

    expect((await getItem(t, cron)).item.urgency).toBe("whenever");
    expect((await getItem(t, question)).item.urgency).toBe("now");
    expect((await getItem(t, fyi)).item.urgency).toBe("today");
  });
});

describe("reminders", () => {
  const states = async (t: Backend, id: string) =>
    (await getItem(t, id)).events
      .filter((event) => event.type === "state_changed")
      .map(({ actor, payload }) => ({ actor, ...payload }));
  const triggers = async (t: Backend, id: string) =>
    (await decisions(t, id)).map(({ trigger, decision }) => [trigger, decision]);

  test("a snoozed item returns to open when its snooze ends and pushes once, at least as today", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "whenever", title: "Check the disk shipment" });
    const snooze = await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "snooze", until: NOW + 60 * MINUTE },
    });
    expect(snooze.status).toBe(200);

    await advance(t, 59 * MINUTE, { only: ["return snoozed items whose time has come"] });
    expect((await getItem(t, id)).item.state).toBe("snoozed");

    await advance(t, 60 * MINUTE, { only: ["return snoozed items whose time has come"] });
    expect((await getItem(t, id)).item.state).toBe("open");
    expect((await states(t, id)).at(-1)).toEqual({
      actor: "cowtail",
      from: "snoozed",
      to: "open",
      reason: "reminder",
    });
    expect(alertPushes()).toHaveLength(1);
    expect(alertPushes()[0]).toMatchObject({
      title: "Check the disk shipment",
      aps: { interruptionLevel: "active" },
    });
    expect(await triggers(t, id)).toEqual([
      ["created", "skipped"],
      ["reminder", "pushed"],
    ]);
  });

  test("a today item snoozed out of its batch pushes only its reminder", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "today", title: "Cert renews in 9 days" });
    await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "snooze", until: NOW + 2 * MINUTE },
    });

    await advance(t, 30 * MINUTE);

    expect(alertPushes()).toHaveLength(1);
    expect((await triggers(t, id)).filter(([, decision]) => decision === "pushed")).toEqual([
      ["reminder", "pushed"],
    ]);
  });

  test("a today item snoozed and unsnoozed by hand before its batch sends pushes nothing", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "today", title: "Cert renews in 9 days" });
    const act = async (body: Record<string, unknown>) =>
      request(t, `/api/me/items/${id}/actions`, {
        method: "POST",
        bearer: await ownerSession(t),
        body,
      });
    await act({ type: "snooze", until: NOW + 60 * MINUTE });
    await advance(t, MINUTE);
    await act({ type: "unsnooze" });

    await advance(t, 30 * MINUTE);

    expect(alertPushes()).toEqual([]);
  });

  test("a now item snoozed between its re-sends pushes its reminder and no older re-send", async () => {
    const t = await backendWithUrgentRepeats();
    const id = await createItem(t, { urgency: "now", title: "Restart ingress in edge?" });
    await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "snooze", until: NOW + 2 * MINUTE },
    });

    await advance(t, 60 * MINUTE, { only: ["return snoozed items whose time has come"] });

    expect((await triggers(t, id)).filter(([, decision]) => decision === "pushed")).toEqual([
      ["created", "pushed"],
      ["reminder", "pushed"],
    ]);
  });

  test("a snoozed item whose deadline passed is left to expire, not returned", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, {
      kind: "question",
      urgency: "today",
      title: "Rebalance now?",
      expiresAt: NOW + 90_000,
    });
    await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "snooze", until: NOW + 60_000 },
    });
    // Both came due since the last tick; the return job runs before the expiry job here.
    vi.setSystemTime(NOW + 100_000);

    await t.mutation(makeFunctionReference<"mutation">("items:returnSnoozedItems"), {});
    await advance(t, 30 * MINUTE);

    expect((await getItem(t, id)).item.state).toBe("expired");
    expect(alertPushes()).toEqual([]);
  });

  test("an item created with a future remindAt sends nothing until then, then returns the same way", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, {
      urgency: "whenever",
      title: "Ping about the renewal",
      remindAt: NOW + 120 * MINUTE,
    });
    expect((await getItem(t, id)).item).toMatchObject({
      state: "snoozed",
      snoozedUntil: NOW + 120 * MINUTE,
    });

    await advance(t, 119 * MINUTE, { only: ["return snoozed items whose time has come"] });
    expect(alertPushes()).toEqual([]);
    expect(await decisions(t, id)).toEqual([]);

    await advance(t, 60 * MINUTE, { only: ["return snoozed items whose time has come"] });
    expect((await states(t, id)).at(-1)).toMatchObject({ to: "open", reason: "reminder" });
    expect(alertPushes()).toHaveLength(1);
    expect(alertPushes()[0]).toMatchObject({
      title: "Ping about the renewal",
      aps: { interruptionLevel: "active" },
    });
    expect(await triggers(t, id)).toEqual([["reminder", "pushed"]]);
  });
});

describe("background sync", () => {
  async function act(t: Backend, id: string, body: Record<string, unknown>) {
    const response = await request(t, `/api/me/items/${id}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body,
    });
    expect(response.status).toBe(200);
  }
  const syncs = () => syncPushes().map((args) => itemSyncPushDataSchema.parse(args.data));

  test("items handled on the web within a few seconds send one background push with the badge left", async () => {
    const t = await newBackendWithSources("cron");
    const approval = (title: string) => createItem(t, { kind: "approval", urgency: "now", title });
    const [first, second, third] = [
      await approval("Restart ingress?"),
      await approval("Drain node-3?"),
      await approval("Rotate the key?"),
    ];

    await act(t, first, { type: "ack" });
    await advance(t, 1_000);
    await act(t, second, { type: "ack" });
    expect(syncPushes()).toEqual([]);

    await advance(t, ITEM_SYNC_WINDOW_MS);
    expect(syncPushes()).toEqual([
      {
        userId: OWNER,
        pushType: "background",
        priority: 5,
        data: { type: "item_sync", badge: 1, itemIds: [first, second] },
      },
    ]);

    // The window closed with its push; the next handled item opens a new one.
    await act(t, third, { type: "ack" });
    await advance(t, ITEM_SYNC_WINDOW_MS);
    expect(syncs().map(({ badge, itemIds }) => [badge, itemIds])).toEqual([
      [1, [first, second]],
      [0, [third]],
    ]);
  });

  test("an item live again before the push sends is left out of it", async () => {
    const t = await newBackendWithSources("cron");
    const back = await createItem(t, { urgency: "today", title: "Snoozed and back" });
    const acked = await createItem(t, { urgency: "today", title: "Acked" });

    await act(t, back, { type: "snooze", until: NOW + 60 * MINUTE });
    await act(t, acked, { type: "ack" });
    await act(t, back, { type: "unsnooze" });
    await advance(t, ITEM_SYNC_WINDOW_MS);

    expect(syncs().map(({ itemIds }) => itemIds)).toEqual([[acked]]);
  });

  test("a batch's items handled in separate windows are named together once none is live", async () => {
    const t = await newBackendWithSources("cron");
    const first = await createItem(t, { urgency: "today", title: "Backup verify failed" });
    const second = await createItem(t, { urgency: "today", title: "Merge queue stalled" });
    await advance(t, 5 * MINUTE);
    expect(alertPushes()[0]).toMatchObject({
      data: { type: "item_batch", itemIds: [first, second] },
    });

    await act(t, first, { type: "ack" });
    await advance(t, ITEM_SYNC_WINDOW_MS);
    await act(t, second, { type: "ack" });
    await advance(t, ITEM_SYNC_WINDOW_MS);

    expect(syncs().map(({ itemIds }) => itemIds.toSorted())).toEqual([
      [first],
      [first, second].toSorted(),
    ]);
  });

  test("an item stops being live once, whether acked, snoozed, answered, resolved or expired", async () => {
    const t = await newBackendWithSources("cron");
    const acked = await createItem(t, { urgency: "today", title: "Acked" });
    const snoozed = await createItem(t, { urgency: "whenever", title: "Snoozed" });
    const answered = await createItem(t, {
      kind: "question",
      urgency: "now",
      title: "Answered",
      actions: [{ type: "reply" }],
    });
    const resolved = await createItem(t, { urgency: "today", title: "Resolved" });
    const expired = await createItem(t, { urgency: "today", expiresAt: NOW + MINUTE });
    const resolve = (id: string) =>
      request(t, `/api/items/${id}/events`, {
        method: "POST",
        bearer: SERVICE,
        body: { type: "state_changed", to: "resolved" },
      });

    await act(t, acked, { type: "ack" });
    await act(t, snoozed, { type: "snooze", until: NOW + 60 * MINUTE });
    await act(t, answered, { type: "reply", text: "Pool B" });
    await resolve(resolved);
    // Already not live: an acked item that resolves syncs nothing more.
    await resolve(acked);
    await advance(t, 2 * MINUTE);

    const handled = syncs().flatMap(({ itemIds }) => itemIds);
    expect(handled.toSorted()).toEqual([acked, snoozed, answered, resolved, expired].toSorted());
  });
});

describe("maintenance windows", () => {
  // Sources alone need no Alertmanager silence, so these windows make no outside call.
  async function startWindow(t: Backend, body: Record<string, unknown>) {
    const response = await request(t, "/api/me/maintenance-windows", {
      method: "POST",
      bearer: SERVICE,
      body: { title: "Cluster upgrade", durationMs: 60 * MINUTE, ...body },
    });
    expect(response.status).toBe(200);
    return maintenanceWindowResponseSchema.parse(response.json).window;
  }

  test("an item a window covers records the window and pushes nothing", async () => {
    const t = await newBackendWithSources("cron");
    const window = await startWindow(t, { sources: ["hermes"] });
    const id = await createItem(t, { urgency: "now", title: "Gateway restarted" });
    await advance(t, 30 * MINUTE);

    expect(alertPushes()).toEqual([]);
    expect((await getItem(t, id)).item.maintenanceWindowId).toBe(window.id);
    expect(await decisions(t, id)).toEqual([
      {
        trigger: "created",
        attempt: 0,
        decision: "skipped",
        why: "maintenance",
        maintenanceWindowId: window.id,
      },
    ]);
  });

  test("an item from a source the window leaves out pushes as usual", async () => {
    const t = await newBackendWithSources("cron");
    await startWindow(t, { sources: ["cron"] });
    const id = await createItem(t, { urgency: "now", title: "Gateway restarted" });

    expect(pushTitles()).toEqual(["Gateway restarted"]);
    expect((await getItem(t, id)).item.maintenanceWindowId).toBeUndefined();
  });

  test("Cowtail's own now items push through a window over every source", async () => {
    const t = await newBackendWithSources("cron");
    await startWindow(t, { sources: ["*"] });
    await createItem(t, { source: "cowtail", urgency: "now", title: "Alert pipeline silent" });

    expect(pushTitles()).toEqual(["Alert pipeline silent"]);
  });

  test("an alert whose labels equal the window's matchers pushes nothing", async () => {
    const t = await newBackendWithSources("cron");
    vi.stubEnv("ALERTMANAGER_BASE_URL", "https://alertmanager.test");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url) => {
        if (String(url) !== "https://alertmanager.test/api/v2/silences") {
          throw new Error(`unexpected fetch ${url}`);
        }
        return Response.json({ silenceID: "silence-1" });
      }),
    );
    const window = await startWindow(t, { matchers: [{ label: "namespace", value: "media" }] });
    const fire = (namespace: string) =>
      request(t, "/api/alerts/webhook", {
        method: "POST",
        bearer: "alertmanager-token",
        body: {
          status: "firing",
          alerts: [
            {
              status: "firing",
              fingerprint: `fp-${namespace}`,
              startsAt: new Date(NOW).toISOString(),
              labels: { alertname: "KubePodCrashLooping", severity: "critical", namespace },
              annotations: { description: "Pod restarted" },
            },
          ],
        },
      });
    expect((await fire("media")).status).toBe(200);
    expect((await fire("edge")).status).toBe(200);
    await advance(t, 1);

    const alerts = (await rows(t, "items")).map((item) => [
      item.context.namespace,
      item.maintenanceWindowId,
    ]);
    expect(alerts).toEqual([
      ["media", window.id],
      ["edge", undefined],
    ]);
    expect(alertPushes()).toHaveLength(1);
  });

  test("a today item batched before a window starts drops out of the batch", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "today", title: "Backup verify failed" });
    await startWindow(t, { sources: ["hermes"] });
    await advance(t, 5 * MINUTE);

    expect(alertPushes()).toEqual([]);
    expect((await decisions(t, id)).map(({ decision, why }) => [decision, why])).toEqual([
      ["batched", undefined],
      ["skipped", "maintenance"],
    ]);
  });
});

describe("service counts and Alert once", () => {
  type ServiceRow = Record<string, unknown> & { slug: string };
  async function services(t: Backend, query = "") {
    const res = await request(t, "/api/me/notification-preferences/services" + query, {
      bearer: await ownerSession(t),
    });
    expect(res.status).toBe(200);
    return (res.json as { services: ServiceRow[]; nextCursor?: string }).services;
  }
  const counts = (rows: ServiceRow[]) =>
    Object.fromEntries(rows.map((s) => [s.slug, [s.notificationCount, s.resendCount]]));
  const directSend = async (t: Backend, source: string) => {
    const res = await request(t, "/api/push/send", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER, source, title: "Notice", body: "Text" },
    });
    expect(res.status).toBe(200);
  };
  const delivered = (sent: number) => ({
    ok: sent > 0,
    userId: OWNER,
    sent,
    failed: sent > 0 ? 0 : 1,
    skipped: 0,
    results: [],
  });

  test("each service counts its visible pushes once, and a mixed batch once per source", async () => {
    const t = await backendWithUrgentRepeats();
    const urgent = await createItem(t, { urgency: "now", title: "Urgent" });
    for (let resend = 1; resend <= 3; resend++) await advance(t, 10 * MINUTE, { only: [] });
    const ack = await request(t, `/api/me/items/${urgent}/actions`, {
      method: "POST",
      bearer: await ownerSession(t),
      body: { type: "ack" },
    });
    expect(ack.status).toBe(200);
    await createItem(t, { urgency: "today", title: "First" });
    await createItem(t, { urgency: "today", title: "Second" });
    await createItem(t, { source: "manual", urgency: "today", title: "Third" });
    await advance(t, 5 * MINUTE);
    sendPushToUser.mockResolvedValueOnce(delivered(2));
    await directSend(t, "cron");
    sendPushToUser.mockResolvedValueOnce(delivered(0));
    await directSend(t, "alertmanager");
    await createItem(t, { source: "alertmanager", urgency: "whenever", title: "Quiet" });
    const test = await request(t, "/api/push/test", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER },
    });
    expect(test.status).toBe(200);
    expect(syncPushes().length).toBeGreaterThan(0);

    expect(counts(await services(t))).toEqual({
      alertmanager: [0, 0],
      cowtail: [0, 0],
      cron: [1, 0],
      hermes: [5, 3],
      manual: [1, 0],
    });
  });

  test("sorting by notifications lists the busiest first, over the last 7 days", async () => {
    const t = await newBackendWithSources("cron");
    await directSend(t, "cron");
    await directSend(t, "cron");
    await directSend(t, "manual");
    const order = async () => (await services(t, "?sort=notifications")).map((s) => s.slug);
    expect(await order()).toEqual(["cron", "manual", "alertmanager", "cowtail", "hermes"]);
    expect((await services(t)).map((s) => s.slug)).toEqual([
      "alertmanager",
      "cowtail",
      "cron",
      "hermes",
      "manual",
    ]);

    await advance(t, 7 * 24 * 60 * MINUTE + MINUTE, { only: [] });
    await directSend(t, "manual");
    expect(await order()).toEqual(["manual", "alertmanager", "cowtail", "cron", "hermes"]);
  });

  test("Alert once is offered to a re-sending service and stops its next re-send", async () => {
    const t = await backendWithUrgentRepeats();
    const id = await createItem(t, { urgency: "now", title: "Urgent" });
    const hermes = async () => (await services(t)).find((s) => s.slug === "hermes");
    expect(await hermes()).toMatchObject({ alertOnce: false, alertOnceOffered: true });
    await advance(t, 10 * MINUTE, { only: [] });
    expect(await hermes()).toMatchObject({ alertOnce: false, alertOnceOffered: true });

    await setSenderSwitch(t, "alertOnce", true);
    expect(await hermes()).toMatchObject({ alertOnce: true, alertOnceOffered: true });
    await advance(t, 30 * MINUTE, { only: [] });
    expect(pushTitles()).toEqual(["Urgent", "Urgent"]);
    expect((await decisions(t, id)).at(-1)).toMatchObject({
      trigger: "resend",
      attempt: 2,
      decision: "skipped",
      why: "alert_once",
    });
  });
});

describe("workload mutes", () => {
  const MEDIA = "/media/deployment/transcoder";
  const SERVICES = "/api/me/notification-preferences/services";

  async function setService(t: Backend, body: Record<string, unknown>, source = "alertmanager") {
    return await request(t, `${SERVICES}/${source}`, {
      method: "PUT",
      bearer: await ownerSession(t),
      body: { field: "notificationsEnabled", ...body },
    });
  }

  async function why(t: Backend, alertname: string) {
    const item = (await rows(t, "items")).find((row) => row.title === alertname)!;
    return (await decisions(t, String(item._id))).at(-1)?.why;
  }

  test("a muted workload stays quiet while its namesake elsewhere and unidentified alerts push", async () => {
    const t = await newBackendWithSources("cron");
    const mute = await setService(t, { workload: MEDIA, enabled: false });
    await fire(t, "MediaTranscoder", { namespace: "media", deployment: "transcoder" });
    await fire(t, "EdgeTranscoder", { namespace: "edge", deployment: "transcoder" });
    await fire(t, "MediaPod", { namespace: "media", pod: "transcoder-7f9c" });
    await fire(t, "NoNamespace", { deployment: "transcoder" });

    expect(pushTitles()).toEqual(["EdgeTranscoder", "MediaPod", "NoNamespace"]);
    expect(await why(t, "MediaTranscoder")).toBe("workload_muted");
    expect(mute.status).toBe(200);
    // The message page says why it came quietly.
    const bearer = await ownerSession(t);
    const page = await request(t, "/api/me/messages", { bearer });
    const rows = (page.json as { messages: { id: string; title: string }[] }).messages;
    const id = rows.find((row) => row.title === "MediaTranscoder")!.id;
    const opened = await request(t, `/api/me/messages/${id}`, { bearer });
    expect((opened.json as { message: { delivery: unknown } }).message.delivery).toEqual({
      outcome: "suppressed",
      reason: "workload_muted",
    });
  });

  test("the service's own mute decides before a workload mute", async () => {
    const t = await newBackendWithSources("cron");
    expect((await setService(t, { workload: MEDIA, enabled: false })).status).toBe(200);
    expect((await setService(t, { enabled: false })).status).toBe(200);
    const urgent = { field: "allowUrgentWhileMuted", enabled: false };
    expect((await setService(t, urgent)).status).toBe(200);
    await fire(t, "MediaTranscoder", { namespace: "media", deployment: "transcoder" });
    await fire(t, "EdgeTranscoder", { namespace: "edge", deployment: "transcoder" });

    expect(pushTitles()).toEqual([]);
    expect(await why(t, "MediaTranscoder")).toBe("source_muted");
    expect(await why(t, "EdgeTranscoder")).toBe("source_muted");
  });

  test("a message names the workload its producer labels identify and whether it is muted", async () => {
    const t = await newBackendWithSources("cron");
    await fire(t, "ProdTranscoder", {
      cluster: "prod",
      namespace: "media",
      workload_type: "StatefulSet",
      workload: "transcoder",
    });
    await fire(t, "MediaPod", { namespace: "media", pod: "transcoder-7f9c" });
    await fire(t, "JobByScrape", { namespace: "media", job: "kube-state-metrics" });

    const prod = { key: "prod/media/statefulset/transcoder", name: "prod · media/transcoder" };
    const workloads = async () => {
      const page = await request(t, "/api/me/messages", { bearer: await ownerSession(t) });
      return (page.json as { messages: { title: string; workload?: unknown }[] }).messages
        .map(({ title, workload }) => [title, workload])
        .sort();
    };
    expect(await workloads()).toEqual([
      ["JobByScrape", undefined],
      ["MediaPod", undefined],
      ["ProdTranscoder", { ...prod, notificationsEnabled: true }],
    ]);
    await setService(t, { workload: prod.key, enabled: false });
    expect((await workloads())[2]).toEqual([
      "ProdTranscoder",
      { ...prod, notificationsEnabled: false },
    ]);
  });

  test("the Alertmanager service lists its muted workloads and Undo restores them by revision", async () => {
    const t = await newBackendWithSources("cron");
    const media = { key: MEDIA, name: "media/transcoder" };
    const muted = (await setService(t, { workload: MEDIA, enabled: false })).json as {
      service: { revision: number; mutedWorkloads: unknown };
      workload: unknown;
    };
    expect(muted.service.mutedWorkloads).toEqual([{ ...media, notificationsEnabled: false }]);
    expect(muted.workload).toEqual({ ...media, notificationsEnabled: false });

    const revision = muted.service.revision;
    const undo = await setService(t, {
      workload: MEDIA,
      enabled: true,
      expectedRevision: revision,
    });
    expect(undo.json).toMatchObject({
      service: { mutedWorkloads: [] },
      workload: { ...media, notificationsEnabled: true },
    });
    const stale = await setService(t, {
      workload: MEDIA,
      enabled: false,
      expectedRevision: revision,
    });
    expect(stale.status).toBe(409);
  });

  test("a workload change is refused for a service without workloads or a key no alert makes", async () => {
    const t = await newBackendWithSources("cron");
    const mute = { workload: MEDIA, enabled: false };
    expect((await setService(t, mute, "hermes")).status).toBe(400);
    expect((await setService(t, { ...mute, workload: "media/transcoder" })).status).toBe(400);
    const hermes = await request(t, SERVICES, { bearer: await ownerSession(t) });
    const services = (hermes.json as { services: { slug: string; mutedWorkloads?: unknown }[] })
      .services;
    expect(services.find((s) => s.slug === "hermes")).not.toHaveProperty("mutedWorkloads");
  });
});

describe("notification preferences endpoints", () => {
  test("round-trip quiet hours, urgency overrides and the approval auth setting", async () => {
    const t = await newBackendWithSources("cron");
    const bearer = await ownerSession(t);
    const read = async () =>
      notificationPreferencesResponseSchema.parse(
        (await request(t, "/api/me/notification-preferences", { bearer })).json,
      ).preferences;

    const saved = {
      dailyRoundupEnabled: true,
      quietHours: { start: "22:00", end: "07:00", timeZone: "Europe/Berlin" },
      urgencyOverrides: { alertmanager: "today", "hermes:fyi": "whenever" },
      requireAuthForApprovals: true,
    };
    expect(await setPreferences(t, saved)).toEqual(saved);
    expect(await read()).toEqual(saved);

    // A field left out keeps its value; null turns quiet hours off.
    expect(await setPreferences(t, { quietHours: null })).toEqual({ ...saved, quietHours: null });
    expect(await read()).toEqual({ ...saved, quietHours: null });
  });
});

describe("temporary sender mutes", () => {
  const HOUR = 60 * MINUTE;
  // NOW is 21:00 in Tokyo and 13:00 in Berlin.
  const berlinQuiet = { start: "22:00", end: "07:30", timeZone: "Europe/Berlin" };
  const hermes = async (t: Backend) => {
    const res = await request(t, "/api/me/notification-preferences/services?q=hermes", {
      bearer: await ownerSession(t),
    });
    return (res.json as { services: Record<string, unknown>[] }).services[0];
  };
  const muteFor = async (t: Backend, duration?: string, expectedStatus = 200) => {
    const res = await request(t, "/api/me/notification-preferences/services/hermes", {
      method: "PUT",
      bearer: await ownerSession(t),
      body: { field: "notificationsEnabled", enabled: false, duration },
    });
    expect(res.status).toBe(expectedStatus);
    return (res.json as { service: Record<string, unknown> }).service;
  };
  const send = async (t: Backend, title: string) => {
    const res = await request(t, "/api/push/send", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER, source: "hermes", title, body: "Text" },
    });
    return res.json as { messageId: string; sent: number };
  };
  beforeEach(() => stubEnv({ DAILY_ROUNDUP_TIMEZONE: "Asia/Tokyo" }));

  // An hour counts from the read or the write, a millisecond or two apart here.
  const inAnHour = () => expect.closeTo(Date.now() + HOUR, -3);
  test.each([
    ["hour", null, inAnHour],
    ["hour", berlinQuiet, inAnHour],
    ["morning", null, () => Date.UTC(2026, 10, 24, 23, 0)],
    ["morning", berlinQuiet, () => Date.UTC(2026, 10, 25, 6, 30)],
    ["indefinite", null, () => undefined],
    ["indefinite", berlinQuiet, () => undefined],
  ] as const)(
    "a mute %s with quiet hours %o shows the resume time the server computed before and after saving",
    async (duration, quietHours, until) => {
      const t = await newBackendWithSources();
      if (quietHours) await setPreferences(t, { quietHours });
      const shown = until();
      expect((await hermes(t)).muteOptions).toEqual(
        expect.arrayContaining([shown === undefined ? { duration } : { duration, until: shown }]),
      );
      const saved = await muteFor(t, duration);
      expect(saved).toMatchObject({ notificationsEnabled: false, mode: "urgent_only" });
      expect(saved.mutedUntil).toEqual(until());
      expect((await hermes(t)).mutedUntil).toBe(saved.mutedUntil);
    },
  );

  test("an expired mute reads as notifications on with the earlier urgent setting and replays nothing", async () => {
    const t = await newBackendWithSources();
    await muteFor(t, "hour");
    await setSenderSwitch(t, "allowUrgentWhileMuted", false);
    expect((await send(t, "Held")).sent).toBe(0);
    await advance(t, HOUR + MINUTE, { only: [] });
    expect(await hermes(t)).toMatchObject({
      notificationsEnabled: true,
      allowUrgentWhileMuted: false,
      mode: "all",
    });
    expect((await hermes(t)).mutedUntil).toBeUndefined();
    expect(pushTitles()).toEqual([]);
    expect((await send(t, "After")).sent).toBe(1);
    expect(pushTitles()).toEqual(["After"]);
  });

  test("a later mute without a duration replaces an earlier end", async () => {
    const t = await newBackendWithSources();
    await muteFor(t, "hour");
    const saved = await muteFor(t);
    expect(saved.mutedUntil).toBeUndefined();
    await advance(t, 2 * HOUR, { only: [] });
    expect(await hermes(t)).toMatchObject({ notificationsEnabled: false, mode: "urgent_only" });
    expect((await send(t, "Still quiet")).sent).toBe(0);
  });

  test("an undone unmute puts back the earlier end", async () => {
    const t = await newBackendWithSources();
    const { mutedUntil } = await muteFor(t, "hour");
    await setSenderSwitch(t, "notificationsEnabled", true);
    const restored = await request(t, "/api/me/notification-preferences/services/hermes", {
      method: "PUT",
      bearer: await ownerSession(t),
      body: { field: "notificationsEnabled", enabled: false, mutedUntil },
    });
    expect(restored.json).toMatchObject({ service: { notificationsEnabled: false, mutedUntil } });
    await advance(t, 2 * HOUR, { only: [] });
    expect(await hermes(t)).toMatchObject({ notificationsEnabled: true, mode: "all" });
  });

  test("muting an expired mute again starts a new one", async () => {
    const t = await newBackendWithSources();
    await muteFor(t, "hour");
    await advance(t, 2 * HOUR, { only: [] });
    const saved = await muteFor(t, "hour");
    expect(saved).toMatchObject({ notificationsEnabled: false, mutedUntil: Date.now() + HOUR });
    expect((await send(t, "Quiet again")).sent).toBe(0);
  });
});

describe("message delivery", () => {
  const detail = async (t: Backend, id: string) => {
    const res = await request(t, `/api/me/messages/${id}`, { bearer: await ownerSession(t) });
    expect(res.status).toBe(200);
    return (res.json as { message: { delivery: unknown } }).message.delivery;
  };
  const sendDirect = async (t: Backend, body: Record<string, unknown> = {}) => {
    const res = await request(t, "/api/push/send", {
      method: "POST",
      bearer: SERVICE,
      body: { userId: OWNER, source: "hermes", title: "Notice", body: "Text", ...body },
    });
    return (res.json as { messageId: string }).messageId;
  };
  const itemMessage = async (t: Backend, itemId: string) => {
    const res = await request(t, "/api/me/messages", { bearer: await ownerSession(t) });
    const rows = (res.json as { messages: { id: string; itemId?: string }[] }).messages;
    return rows.find((row) => row.itemId === itemId)!.id;
  };

  test("a direct message a device received reads as sent", async () => {
    const t = await newBackendWithSources();
    expect(await detail(t, await sendDirect(t))).toEqual({ outcome: "sent" });
  });

  test("a direct message from a muted sender reads as suppressed for the mute", async () => {
    const t = await newBackendWithSources();
    await setSenderSwitch(t, "notificationsEnabled", false);
    expect(await detail(t, await sendDirect(t))).toEqual({
      outcome: "suppressed",
      reason: "source_muted",
    });
  });

  test("a direct message no device took reads as failed", async () => {
    const t = await newBackendWithSources();
    sendPushToUser.mockResolvedValueOnce({
      ok: false,
      userId: OWNER,
      sent: 0,
      failed: 1,
      skipped: 0,
      results: [],
    });
    expect(await detail(t, await sendDirect(t))).toEqual({ outcome: "failed" });
  });

  test("an item message waiting in a today batch reads as pending, then sent", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "today", title: "Batched" });
    const message = await itemMessage(t, id);
    expect(await detail(t, message)).toEqual({ outcome: "pending" });
    await advance(t, 5 * MINUTE);
    expect(await detail(t, message)).toEqual({ outcome: "sent" });
  });

  test("a whenever item message reads as suppressed for its urgency", async () => {
    const t = await newBackendWithSources("cron");
    const id = await createItem(t, { urgency: "whenever" });
    expect(await detail(t, await itemMessage(t, id))).toEqual({
      outcome: "suppressed",
      reason: "whenever",
    });
  });
});

describe("deployment notifications", () => {
  function report(t: Backend, version: string, kind: "done" | "failure", repository = "tools") {
    return createItem(t, {
      source: "cron",
      kind,
      urgency: kind === "failure" ? "now" : "today",
      title: `Relay ${version} ${kind}`,
      context: { app: "Relay", tag: version },
      dedupeKey: `deployer:Relay:${repository}:${version}`,
    });
  }

  test("a retry recovers only its own installation and preserves the last installed version", async () => {
    const t = await newBackendWithSources("cron");
    await report(t, "v1", "done");
    const failed = await report(t, "v2", "failure");
    const other = await report(t, "v2", "failure", "other");
    const next = await report(t, "v2", "done");
    expect((await getItem(t, failed)).item.state).toBe("resolved");
    expect((await getItem(t, other)).item.state).toBe("open");
    expect((await getItem(t, next)).item.brief).toMatchObject({
      kind: "deployment",
      previousVersion: "v1",
      version: "v2",
      result: "recovered",
    });
    const page = (await request(t, "/api/me/messages", { bearer: await ownerSession(t) })).json as {
      messages: { id: string; itemId: string; unread: boolean }[];
      highlights: unknown;
    };
    const message = (id: string) => page.messages.find((m) => m.itemId === id)!;
    expect(message(failed).unread).toBe(false);
    expect(page.highlights).toEqual([
      { lane: "attention", ids: [message(other).id] },
      { lane: "settled", ids: [message(next).id] },
    ]);
  });

  test("a new failure after success is a fresh interruption, repeated failures are one thread", async () => {
    const t = await newBackendWithSources("cron");
    await report(t, "v2", "done");
    const failure = await report(t, "v2", "failure");
    await report(t, "v2", "failure");
    expect((await getItem(t, failure)).item.brief).toMatchObject({
      result: "failed",
      repeats: 2,
      lane: "attention",
    });
    expect(pushTitles()).toEqual(["Relay v2 failure"]);
  });
});

test("an expired decision never escapes a delayed delivery batch", async () => {
  const t = await newBackendWithSources("cron");
  const id = await createItem(t, {
    kind: "approval",
    title: "Restart?",
    urgency: "today",
    expiresAt: NOW + MINUTE,
    actions: [{ type: "approve" }, { type: "deny" }],
  });
  await advance(t, 5 * MINUTE, { only: [] });
  expect(pushTitles()).toEqual([]);
  expect(await decisions(t, id)).toContainEqual(
    expect.objectContaining({ decision: "skipped", why: "handled" }),
  );
});

describe("critical delivery", () => {
  test("a sender can page immediately on every send route and an ordinary urgent send stays time sensitive", async () => {
    const t = await newBackendWithSources("cron");
    const registration = await request(t, "/api/sources", {
      method: "POST",
      bearer: SERVICE,
      body: { slug: "cluster-monitor", displayName: "Cluster monitor" },
    });
    const bearer = (registration.json as { token: string }).token;
    const send = async () =>
      request(t, "/api/messages", {
        method: "POST",
        bearer,
        body: { message: "Cluster unavailable", priority: "critical", idempotencyKey: "outage-1" },
      });
    const first = await send();
    expect(first.status).toBe(200);
    expect((await send()).json).toEqual({ ...(first.json as object), created: false });
    await advance(t, 1, { only: [] });
    await createItem(t, { kind: "failure", urgency: "critical", title: "Lost quorum" });
    for (const priority of ["critical", "urgent"]) {
      const result = await request(t, "/api/push/send", {
        method: "POST",
        bearer: SERVICE,
        body: { userId: OWNER, priority, title: "Storage", body: "Down" },
      });
      expect(result.status).toBe(200);
    }
    expect(alertPushes().map((p) => p.aps)).toMatchObject(
      ["critical", "critical", "critical", "time-sensitive"].map((interruptionLevel) => ({
        interruptionLevel,
      })),
    );
  });

  test("a specific rule wins over the sender and critical delivery can be removed", async () => {
    const t = await newBackendWithSources("cron");
    const urgencyOverrides = { hermes: "now", "hermes:approval": "now" };
    await setPreferences(t, { urgencyOverrides, criticalOverrides: ["hermes"] });
    await createItem(t, { kind: "failure", urgency: "today" });
    await createItem(t, { kind: "approval", urgency: "critical" });
    await setPreferences(t, { urgencyOverrides, criticalOverrides: [] });
    await createItem(t, { kind: "failure", urgency: "critical" });
    expect(alertPushes().map((p) => p.aps)).toMatchObject([
      { interruptionLevel: "critical" },
      { interruptionLevel: "time-sensitive" },
      { interruptionLevel: "time-sensitive" },
    ]);
  });

  test("a firing critical-severity alert pages and a warning does not", async () => {
    const t = await newBackendWithSources("cron");
    await fire(t, "CephLostQuorum", { namespace: "rook-ceph", severity: "Critical" });
    await fire(t, "DiskFilling", { namespace: "media", severity: "warning" });
    await advance(t, 5 * MINUTE);

    expect(
      (await rows(t, "items")).map(({ title, urgency, critical }) => [title, urgency, critical]),
    ).toEqual([
      ["CephLostQuorum", "now", true],
      ["DiskFilling", "today", undefined],
    ]);
    expect(alertPushes()).toMatchObject([
      { title: "CephLostQuorum", aps: { interruptionLevel: "critical" } },
      { title: "DiskFilling", aps: { interruptionLevel: "active" } },
    ]);
  });

  test("the owner's rule for Alertmanager wins over a critical severity", async () => {
    const t = await newBackendWithSources("cron");
    await setPreferences(t, { urgencyOverrides: { alertmanager: "now" }, criticalOverrides: [] });
    await fire(t, "CephLostQuorum", { namespace: "rook-ceph" });

    expect(alertPushes()).toMatchObject([
      { title: "CephLostQuorum", aps: { interruptionLevel: "time-sensitive" } },
    ]);
  });
});
