import type { ItemAction, ItemKind, ItemState } from "@maudecode/cowtail-protocol";
import { describe, expect, test } from "vitest";

import {
  type AlertWorkflowState,
  itemAvailableActions,
  itemStanding,
  itemStatus,
} from "./itemModel";

const ack = { type: "ack" } as const;
const read = { type: "read" } as const;
const snooze = { type: "snooze" } as const;
const unsnooze = { type: "unsnooze" } as const;
const approve = { type: "approve" } as const;
const deny = { type: "deny" } as const;
const reply = { type: "reply" } as const;
const link = { type: "open", url: "https://logs.example.test/run/1" } as const;

const replyTo = { sessionKey: "main" };

function offered(
  kind: ItemKind,
  state: ItemState,
  actions: ItemAction[],
  item: { answeredAt?: number; replyTo?: Record<string, unknown> } = {},
) {
  return itemAvailableActions({ kind, state, actions, ...item });
}

describe("itemAvailableActions", () => {
  test.each(["fyi", "done", "failure", "alert"] as const)(
    "an open %s its producer gave no actions offers Read and Snooze",
    (kind) => {
      expect(offered(kind, "open", [])).toEqual([read, snooze]);
    },
  );

  test.each([
    ["approval", [approve, deny]],
    ["question", [reply]],
  ] as const)("an open %s offers Acknowledge and Snooze after its answers", (kind, actions) => {
    expect(offered(kind, "open", [...actions])).toEqual([...actions, ack, snooze]);
  });

  test("an action the producer declared keeps its place and lists once", () => {
    expect(offered("failure", "open", [snooze, link, ack], { replyTo })).toEqual([
      snooze,
      link,
      ack,
    ]);
  });

  test("an ack that goes back to nobody is Read", () => {
    expect(offered("failure", "open", [ack, link])).toEqual([link, read, snooze]);
  });

  test.each<[AlertWorkflowState, boolean]>([
    ["active", false],
    ["queued", false],
    ["investigating", false],
    ["monitoring", false],
    ["needsReview", true],
    ["investigationFailed", true],
  ])("an alert whose workflow is %s is cleared by reading: %s", (workflow, clears) => {
    const alert = { kind: "alert", state: "open", actions: [] } as const;
    expect(itemAvailableActions({ ...alert, actions: [] }, workflow)).toEqual(
      clears ? [read, snooze] : [snooze],
    );
  });

  test("a snoozed item keeps its declared actions and offers Unsnooze", () => {
    expect(offered("approval", "snoozed", [approve, deny])).toEqual([approve, deny, unsnooze]);
  });

  test("an acked item keeps its declared actions but Acknowledge", () => {
    expect(offered("failure", "acked", [ack, snooze, link], { replyTo })).toEqual([snooze, link]);
  });

  test("an answered item offers no further answer and nothing synthesized", () => {
    expect(offered("fyi", "open", [reply, link], { answeredAt: 1 })).toEqual([link]);
  });

  test("an answered item snoozed from its push still offers Unsnooze", () => {
    expect(offered("fyi", "snoozed", [reply, link], { answeredAt: 1 })).toEqual([link, unsnooze]);
  });

  test("a closed item keeps only its links", () => {
    expect(offered("fyi", "resolved", [ack, link])).toEqual([link]);
  });
});

describe("itemStanding", () => {
  test("a named outcome leads, then Hermes, then the owner, then the state", () => {
    const quiet = { awaitsResponse: false, needsOwner: false };
    const open = { ...quiet, state: "open" } as const;
    expect(
      itemStanding({
        state: "resolved",
        awaitsResponse: false,
        needsOwner: false,
        investigationStep: "investigating",
        outcome: "fixed",
      }),
    ).toBe("fixed");
    expect(itemStanding({ ...open, needsOwner: true, investigationStep: "failed" })).toBe(
      "investigation-failed",
    );
    expect(itemStanding({ ...open, investigationStep: "queued" })).toBe("queued");
    expect(itemStanding({ ...open, needsOwner: true })).toBe("needs-owner");
    expect(itemStanding({ ...quiet, state: "snoozed" })).toBe("snoozed");
    // An outcome with no name of its own falls through to the state.
    expect(itemStanding({ ...quiet, state: "resolved", outcome: "other" })).toBe("resolved");
    // What the owner did with it leads what Hermes left on it.
    const acked = { ...quiet, state: "acked", investigationStep: "failed" } as const;
    expect(itemStanding(acked)).toBe("read");
    expect(itemStanding({ ...acked, awaitsResponse: true })).toBe("acked");
  });
});

describe("itemStatus", () => {
  test.each([
    ["fixed", "handled"],
    ["self-resolved", "handled"],
    ["noise", "handled"],
    ["resolved", "handled"],
    ["expired", "handled"],
    ["acked", "handled"],
    ["read", "handled"],
    ["queued", "in_progress"],
    ["investigating", "in_progress"],
    ["open", "in_progress"],
    ["snoozed", "in_progress"],
    ["needs-owner", "needs_you"],
    ["investigation-failed", "needs_you"],
    ["escalated", "needs_you"],
  ] as const)("an item standing %s is %s", (standing, status) => {
    expect(itemStatus(standing)).toBe(status);
  });
});
