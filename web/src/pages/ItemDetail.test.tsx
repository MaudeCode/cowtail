import { screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { expect, test } from "vitest";

import { stubApi } from "../test/api";
import { item } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import ItemDetail from "./ItemDetail";

const open = (record: ReturnType<typeof item>, reply: unknown = { ok: true, item: record }) => {
  const api = stubApi({
    "GET /actions/api/items/item-1": { ok: true, item: record, events: [] },
    "POST /actions/api/me/items/item-1/actions": reply,
  });
  renderWithProviders(
    <Routes>
      <Route path="/items/:id" element={<ItemDetail />} />
    </Routes>,
    { route: "/items/item-1" },
  );
  return (method: string) =>
    api.calls.filter((call) => call.method === method).map(({ body }) => body);
};

test("opening an item that reading clears reads it once and offers no Mark read button", async () => {
  const sent = open(
    item({ kind: "done", availableActions: [{ type: "read" }, { type: "snooze" }] }),
  );

  await waitFor(() => expect(sent("POST")).toEqual([{ type: "read" }]));
  // The write rereads the item, which still offers Read here: the page does not send it again.
  await waitFor(() => expect(sent("GET").length).toBeGreaterThan(1));
  await screen.findByRole("button", { name: "Snooze" });
  expect(screen.queryByRole("button", { name: "Mark read" })).toBeNull();
  expect(sent("POST")).toHaveLength(1);
});

test("a read that failed on opening leaves Mark read on the page", async () => {
  open(item({ availableActions: [{ type: "read" }] }), { status: 503, body: { error: "Later" } });

  await screen.findByRole("button", { name: "Mark read" });
});

test("opening an item whose sender waits for a response sends nothing and offers Acknowledge", async () => {
  const sent = open(
    item({
      kind: "approval",
      availableActions: [
        { type: "approve" },
        { type: "deny" },
        { type: "ack" },
        { type: "snooze" },
      ],
    }),
  );

  await screen.findByRole("button", { name: "Acknowledge" });
  expect(sent("POST")).toEqual([]);
});
