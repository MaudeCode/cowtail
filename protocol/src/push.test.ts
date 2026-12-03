import { describe, expect, test } from "vitest";

import { mailboxReadAllRequestSchema } from "./push.ts";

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
