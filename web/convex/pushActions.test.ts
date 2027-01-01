import { itemKinds, type ItemAction, type ItemKind } from "@maudecode/cowtail-protocol";
import { describe, expect, test } from "vitest";

import type { Id } from "./_generated/dataModel";
import { batchPush, itemPush, itemSyncPush, itemSyncPushes } from "./itemDelivery";
import { apnsDeliveryHeaders, buildApnsPayload } from "./pushActions";

describe("APNS payload construction", () => {
  test("does not let custom data override server-owned aps fields", () => {
    const payload = JSON.parse(
      buildApnsPayload({
        deviceToken: "device-token",
        title: "Cowtail",
        body: "OpenClaw replied",
        data: {
          aps: {
            contentAvailable: 1,
          },
          threadId: "thread-1",
        },
      }),
    );

    expect(payload).toEqual({
      threadId: "thread-1",
      aps: {
        alert: {
          title: "Cowtail",
          body: "OpenClaw replied",
        },
        sound: "default",
      },
    });
  });
});

describe("APNs delivery", () => {
  test("an alert goes as an alert at priority 10 unless the caller says otherwise", () => {
    expect(apnsDeliveryHeaders({})).toEqual({ "apns-push-type": "alert", "apns-priority": "10" });
    expect(apnsDeliveryHeaders({ pushType: "background", priority: 5 })).toEqual({
      "apns-push-type": "background",
      "apns-priority": "5",
    });
  });

  test("APNs coalesces retries of one mailbox message without merging different messages", () => {
    const headers = (mailboxMessageId: string) =>
      apnsDeliveryHeaders({ data: { mailboxMessageId }, aps: { category: "ITEM_ACK" } });
    expect(headers("first")["apns-collapse-id"]).toBe("first");
    expect(headers("second")["apns-collapse-id"]).toBe("second");
    expect(headers("x".repeat(65))).not.toHaveProperty("apns-collapse-id");
  });

  test("an item sync goes as a background push at priority 5 with the badge and item ids", () => {
    const sync = itemSyncPush(["item-1", "item-2"], 4);
    expect(apnsDeliveryHeaders(sync)).toEqual({
      "apns-push-type": "background",
      "apns-priority": "5",
    });
    expect(JSON.parse(buildApnsPayload({ deviceToken: "device-token", ...sync }))).toEqual({
      type: "item_sync",
      badge: 4,
      itemIds: ["item-1", "item-2"],
      aps: { "content-available": 1 },
    });
  });
});

describe("item sync payloads", () => {
  // Convex ids are 32 characters.
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, n) => `${prefix}${n}`.padEnd(32, "j"));

  test("a burst too large for one push splits into pushes inside 4 KB, a batch never split", () => {
    const batch = ids("b", 42);
    const groups = [...ids("a", 70).map((id) => [id]), batch, ...ids("c", 70).map((id) => [id])];

    const pushes = itemSyncPushes(groups, 9);

    expect(pushes.length).toBeGreaterThan(1);
    for (const push of pushes) {
      const bytes = Buffer.byteLength(buildApnsPayload({ deviceToken: "device-token", ...push }));
      expect(bytes).toBeLessThanOrEqual(4096);
      expect(push.data.badge).toBe(9);
    }
    expect(pushes.flatMap((push) => push.data.itemIds)).toEqual(groups.flat());
    expect(pushes.filter((push) => push.data.itemIds.includes(batch[0]))[0].data.itemIds).toEqual(
      expect.arrayContaining(batch),
    );
  });
});

describe("item push payloads", () => {
  const categories: Record<ItemKind, string> = {
    approval: "ITEM_APPROVAL",
    question: "ITEM_QUESTION",
    alert: "ITEM_NOTICE",
    failure: "ITEM_NOTICE",
    fyi: "ITEM_NOTICE",
    done: "ITEM_NOTICE",
  };
  const answers: Partial<Record<ItemKind, ItemAction[]>> = {
    approval: [{ type: "approve" }, { type: "deny" }],
    question: [{ type: "reply" }],
  };
  const levels = { now: "time-sensitive", today: "active" } as const;
  const hermes = { slug: "hermes", displayName: "Hermes" };
  const cowtail = { slug: "cowtail", displayName: "Cowtail" };

  const item = (kind: ItemKind, urgency: "now" | "today", dedupeKey?: string) => ({
    _id: "item-1" as Id<"items">,
    kind,
    urgency,
    title: "Restart ingress in edge?",
    body: "kubectl rollout restart deploy/ingress -n edge",
    dedupeKey,
    actions: answers[kind] ?? [],
    sourceInfo: hermes,
  });
  const payload = (pushed: ReturnType<typeof itemPush>) =>
    JSON.parse(buildApnsPayload({ deviceToken: "device-token", ...pushed }));

  for (const kind of itemKinds) {
    for (const urgency of ["now", "today"] as const) {
      test(`a ${urgency} ${kind} item`, () => {
        expect(payload(itemPush(item(kind, urgency, "ingress:edge"), 3))).toEqual({
          itemId: "item-1",
          source: hermes,
          aps: {
            alert: {
              title: "Restart ingress in edge?",
              body: "kubectl rollout restart deploy/ingress -n edge",
            },
            sound: "default",
            "mutable-content": 1,
            "interruption-level": levels[urgency],
            "thread-id": "ingress:edge",
            badge: 3,
            category: categories[kind],
          },
        });
      });
    }
  }

  test("an approval asks for Face ID on the lock screen while the owner requires it", () => {
    const protectedApproval = { ...item("approval", "now"), approvalNeedsAuth: true };
    const protectedAlert = { ...item("alert", "now"), approvalNeedsAuth: true };

    expect(payload(itemPush(protectedApproval, 0)).aps.category).toBe("ITEM_APPROVAL_AUTH");
    expect(payload(itemPush(protectedAlert, 0)).aps.category).toBe("ITEM_NOTICE");
  });

  test("an item whose sender waits for something other than a reply offers Acknowledge", () => {
    const choice = {
      ...item("question", "now"),
      actions: [{ type: "choose" as const, options: ["Yes", "No"] }],
    };
    const confirmed = {
      ...item("failure", "now"),
      actions: [{ type: "ack" as const }],
      replyTo: { sessionKey: "main" },
    };
    expect(payload(itemPush(choice, 0)).aps.category).toBe("ITEM_ACK");
    expect(payload(itemPush(confirmed, 0)).aps.category).toBe("ITEM_ACK");
  });

  test("an open action is the tap's destination unless the sender waits for a response", () => {
    const url = "https://forge.example.com/epics/7";
    const open: ItemAction[] = [
      { type: "open", url },
      { type: "open", url: "https://forge.example.com/runs/1" },
    ];
    const notice = { ...item("done", "now"), actions: open };
    const openUrl = (pushed: ReturnType<typeof itemPush>) => payload(pushed).openUrl;

    expect(openUrl(itemPush(notice, 0))).toBe(url);
    expect(openUrl(batchPush([notice], 0, cowtail))).toBe(url);

    for (const kind of ["approval", "question"] as const) {
      const waiting = { ...item(kind, "now"), actions: [...open, ...answers[kind]!] };
      expect(payload(itemPush(waiting, 0))).not.toHaveProperty("openUrl");
    }
    const linked = { ...item("done", "now"), links: [{ label: "Pull request", url }] };
    expect(payload(itemPush(linked, 0))).not.toHaveProperty("openUrl");
    expect(payload(batchPush([notice, notice], 0, cowtail))).not.toHaveProperty("openUrl");
  });

  test("a push for the longest item a producer may send stays inside APNs' 4 KB", () => {
    const source = {
      slug: "s".repeat(32),
      displayName: "Ä".repeat(40),
      iconUrl: `https://cowtail.example.com/actions/api/sources/${"s".repeat(32)}/icon`,
    };
    const longest = {
      ...item("question", "now", "k".repeat(500)),
      title: "Ä".repeat(500),
      body: "🐄".repeat(20_000),
      sourceInfo: source,
    };
    for (const pushed of [
      itemPush(longest, 99),
      batchPush([longest, longest, longest], 99, source),
    ]) {
      const bytes = Buffer.byteLength(buildApnsPayload({ deviceToken: "device-token", ...pushed }));
      expect(bytes).toBeLessThanOrEqual(4096);
      expect(pushed.body).toContain("…");
    }

    // The URL's limit is in JSON-encoded bytes, where a quote takes two.
    const linked = (length: number) =>
      itemPush(
        {
          ...longest,
          // Convex ids are 32 characters.
          _id: "i".repeat(32) as Id<"items">,
          mailboxId: "m".repeat(32) as Id<"mailboxMessages">,
          alertId: "a".repeat(32) as Id<"alerts">,
          critical: true,
          actions: [
            { type: "open", url: 'https://forge.example.com/?q="'.padEnd(length - 1, "q") },
          ],
        },
        9_999,
      );
    const fits = buildApnsPayload({ deviceToken: "device-token", ...linked(500) });
    expect(JSON.parse(fits).openUrl).toHaveLength(499);
    expect(Buffer.byteLength(fits)).toBeLessThanOrEqual(4096);
    expect(linked(501).data).not.toHaveProperty("openUrl");
  });

  test("a batch lists its item ids while they fit, and stays inside APNs' 4 KB", () => {
    const longest = {
      ...item("fyi", "today"),
      title: "Ä".repeat(500),
      sourceInfo: { slug: "s".repeat(32), displayName: "Ä".repeat(40) },
    };
    // Convex ids are 32 characters.
    const batch = (size: number) =>
      Array.from({ length: size }, (_, n) => ({
        ...longest,
        _id: String(n).padStart(32, "j") as Id<"items">,
      }));

    const fits = batchPush(batch(42), 7, longest.sourceInfo);
    expect(fits.data).toMatchObject({ type: "item_batch", count: 42 });
    expect((fits.data as { itemIds?: string[] }).itemIds).toHaveLength(42);
    const bytes = Buffer.byteLength(buildApnsPayload({ deviceToken: "device-token", ...fits }));
    expect(bytes).toBeLessThanOrEqual(4096);
    const oversized = batchPush(batch(43), 7, longest.sourceInfo, "batch-ref").data;
    expect(oversized).not.toHaveProperty("itemIds");
    expect(oversized).toMatchObject({ batchId: "batch-ref" });
  });

  test("a push names its source, with the icon URL only when the source has an icon", () => {
    const iconUrl = "https://cowtail.example.com/actions/api/sources/deployer/icon";
    const deployer = { slug: "deployer", displayName: "Mac deployer", iconUrl };
    expect(payload(itemPush({ ...item("done", "now"), sourceInfo: deployer }, 0))).toMatchObject({
      source: { slug: "deployer", displayName: "Mac deployer", iconUrl },
      aps: { "mutable-content": 1 },
    });
    expect(payload(itemPush(item("done", "now"), 0)).source).toEqual(hermes);

    const two = [item("fyi", "today"), { ...item("fyi", "today"), sourceInfo: deployer }];
    expect(payload(batchPush(two, 1, cowtail))).toMatchObject({
      type: "item_batch",
      source: cowtail,
      aps: { "mutable-content": 1 },
    });
  });

  test("critical pages use full-volume critical sound and normal alerts keep the default", () => {
    const page = { ...item("alert", "now"), critical: true };
    expect(payload(itemPush(page, 1)).aps).toMatchObject({
      "interruption-level": "critical",
      sound: { critical: 1, name: "default", volume: 1 },
    });
    expect(payload(itemPush({ ...page, urgency: "today" }, 1)).aps).toMatchObject({
      "interruption-level": "active",
      sound: "default",
    });
  });

  test("one incident groups alerts on the phone without losing either route", () => {
    const first = {
      ...item("alert", "today"),
      title: "Replica unavailable",
      incidentId: "inc-1" as Id<"incidents">,
      incidentTitle: "Edge",
    };
    const second = { ...first, _id: "item-2" as Id<"items">, title: "Restart loop" };
    const group = payload(batchPush([first, second], 2, cowtail, "batch-1"));
    expect(group).toMatchObject({
      itemIds: ["item-1", "item-2"],
      aps: {
        "thread-id": "incident:inc-1",
        alert: { title: "2 alerts · Edge", body: "Replica unavailable · Restart loop" },
      },
    });
    expect(payload(itemPush(first, 1))).toMatchObject({
      itemId: "item-1",
      aps: { "thread-id": "incident:inc-1" },
    });
    expect(
      payload(batchPush([first, { ...second, incidentId: "inc-2" as Id<"incidents"> }], 2, cowtail))
        .aps,
    ).not.toHaveProperty("thread-id");
  });

  test("an item without a dedupeKey threads by its id, and an alert item names its alert", () => {
    const pushed = payload(
      itemPush({ ...item("alert", "now"), alertId: "alert-1" as Id<"alerts"> }, 0),
    );
    expect(pushed).toMatchObject({
      itemId: "item-1",
      alertId: "alert-1",
      aps: { "thread-id": "item-1", badge: 0 },
    });
  });
});
