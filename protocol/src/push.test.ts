import { describe, expect, test } from "vitest";

import { mailboxPageResponseSchema, mailboxReadAllRequestSchema } from "./push.ts";

describe("marking every message read", () => {
  test("names a time and at most a sender, never the list's search or unread filter", () => {
    const valid = (body: unknown) => mailboxReadAllRequestSchema.safeParse(body).success;
    expect(valid({ before: 1_800_000_000_000 })).toBe(true);
    expect(valid({ source: "backups", before: 1_800_000_000_000 })).toBe(true);
    expect(valid({})).toBe(false);
    expect(valid({ source: "", before: 1 })).toBe(false);
    expect(valid({ before: 1, q: "disk" })).toBe(false);
    expect(valid({ before: 1, unread: true })).toBe(false);
  });
});

const row = {
  id: "m1",
  source: { slug: "alertmanager", displayName: "Alertmanager" },
  title: "DiskPressure",
  hasTitle: true,
  bodyPreview: "Disk is full",
  receivedAt: 1_700_000_000_000,
  unread: true,
};
const page = (message: object) => ({
  ok: true,
  messages: [message],
  badge: 1,
  historyPending: false,
});

describe("mailbox rows", () => {
  test("carry the item's status for a message with an item", () => {
    const parsed = mailboxPageResponseSchema.parse(
      page({ ...row, itemId: "i1", itemStatus: "handled" }),
    );
    expect(parsed.messages[0]?.itemStatus).toBe("handled");
    expect(mailboxPageResponseSchema.parse(page(row)).messages[0]?.itemStatus).toBeUndefined();
  });

  test("refuse a status outside needs_you, in_progress and handled", () => {
    expect(
      mailboxPageResponseSchema.safeParse(page({ ...row, itemId: "i1", itemStatus: "resolved" }))
        .success,
    ).toBe(false);
  });
});
