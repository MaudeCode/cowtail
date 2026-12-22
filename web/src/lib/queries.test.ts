import { expect, test } from "vitest";

import { inbox, item } from "../test/fixtures";
import { showActionInInbox } from "./queries";

// A poll can return the server's result of a write still waiting for its reply.
test("a snooze or unsnooze shown over the server's result of it changes nothing", () => {
  const until = new Date(2030, 0, 2, 9, 0).getTime();
  const snoozed = inbox({
    upcoming: [
      item({ state: "snoozed", needsOwner: false, needsOwnerWhenOpen: true, snoozedUntil: until }),
    ],
  });
  const reopened = inbox({ needsYou: [item({ kind: "approval", needsOwner: true })] });

  expect(showActionInInbox(snoozed, "item-1", { type: "snooze", until }) ?? snoozed).toEqual(
    snoozed,
  );
  expect(showActionInInbox(reopened, "item-1", { type: "unsnooze" }) ?? reopened).toEqual(reopened);
});

test("a read report leaves the inbox at once, and a read alert stays until it recovers", () => {
  const before = inbox({ needsYou: [item(), item({ id: "item-2", alertId: "alert-1" })] });

  const shown = showActionInInbox(before, "item-1", { type: "read" });

  expect(shown?.needsYou.map(({ id }) => id)).toEqual(["item-2"]);
  expect(shown?.counts).toMatchObject({ needsYou: 1, withHermes: 0 });
  expect(showActionInInbox(before, "item-2", { type: "read" })?.withHermes).toMatchObject([
    { id: "item-2", state: "acked", standing: "read", needsOwner: false },
  ]);
});
