import type { IncidentGetResponse, ItemInboxResponse } from "@maudecode/cowtail-protocol";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { useLocation } from "react-router-dom";

import { AppRoutes } from "./App";
import { stubApi } from "./test/api";
import {
  hermesStatus,
  inbox,
  incidentDetail,
  incidentSummary,
  item,
  MAINTENANCE,
  maintenanceWindow,
  NOW,
  preferences,
  recentRuns,
  SESSION,
  signedIn,
  stats,
} from "./test/fixtures";
import { renderWithProviders } from "./test/render";
import { formatClock, formatWhen } from "./lib/format";

function Address() {
  const location = useLocation();
  return <output data-testid="address">{location.pathname + location.search}</output>;
}

function renderApp(route: string) {
  return renderWithProviders(
    <>
      <AppRoutes />
      <Address />
    </>,
    { route },
  );
}

const sectionLabels = () =>
  screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.firstChild?.textContent);

const sessionReads = (calls: { method: string; path: string }[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === SESSION).length;

const signedOut = { [SESSION]: { status: 401, body: { ok: false, error: "Unauthorized" } } };

describe("signed out", () => {
  test("every address shows only the login page, whose button starts the Pocket ID sign-in", async () => {
    stubApi({
      ...signedOut,
      "GET /actions/api/auth/providers": {
        apple: true,
        appleWeb: false,
        oidc: { name: "Pocket ID" },
      },
    });

    renderApp("/history?source=alertmanager");

    const signIn = await screen.findByRole("link", { name: "Sign in with Pocket ID" });
    expect(signIn).toHaveAttribute("href", "/actions/api/auth/oidc/start?client=web");
    expect(screen.queryByRole("link", { name: "Sign in with Apple" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  test("when the server offers only Apple on the web, the login page shows only Sign in with Apple", async () => {
    stubApi({ ...signedOut, "GET /actions/api/auth/providers": { apple: true, appleWeb: true } });

    renderApp("/");

    const signIn = await screen.findByRole("link", { name: "Sign in with Apple" });
    expect(signIn).toHaveAttribute("href", "/actions/api/auth/apple/start");
    expect(screen.getAllByRole("link")).toEqual([signIn]);
    expect(screen.queryByText(/Web sign-in is not configured/)).not.toBeInTheDocument();
  });

  test("when the server offers Apple and OIDC, the login page shows both buttons", async () => {
    stubApi({
      ...signedOut,
      "GET /actions/api/auth/providers": {
        apple: true,
        appleWeb: true,
        oidc: { name: "Pocket ID" },
      },
    });

    renderApp("/");

    await screen.findByRole("link", { name: "Sign in with Apple" });
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Sign in with Apple",
      "Sign in with Pocket ID",
    ]);
  });

  test("without a web provider the login page names the variables that turn each on", async () => {
    stubApi({ ...signedOut, "GET /actions/api/auth/providers": { apple: true, appleWeb: false } });

    renderApp("/");

    expect(await screen.findByText(/Web sign-in is not configured/)).toBeInTheDocument();
    expect(screen.getByText("APPLE_WEB_SERVICES_ID")).toBeInTheDocument();
    expect(screen.getByText(/OIDC_ISSUER_URL/).textContent?.split("\n")).toEqual([
      "OIDC_ISSUER_URL",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "COWTAIL_OWNER_OIDC_SUBJECT",
    ]);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

const fixed = item({
  id: "item-9",
  standing: "fixed",
  state: "resolved",
  needsOwner: false,
  outcome: "fixed",
  resolvedAt: NOW - 60_000,
  resolvedAfterMs: 19 * 60_000,
  createdDate: "2026-11-23",
  fix: {
    id: "fix-1",
    timestamp: NOW,
    alertIds: ["alert-1"],
    description: "Raised the memory limit",
    rootCause: "OOMKilled",
    scope: "reactive",
    commit: "a41c9e2d",
  },
});

const priorOccurrence = {
  alertId: "alert-0",
  firedAt: Date.UTC(2026, 10, 12, 12),
  resolvedAt: Date.UTC(2026, 10, 12, 13),
  outcome: "fixed" as const,
  rootCause: "OOMKilled",
  summary: "Pod crash looped",
  cause: "OOMKilled at 256Mi",
  fixCommit: "7be01d4e",
  fixes: [{ description: "Raise the limit", rootCause: "OOMKilled", commit: "7be01d4e" }],
};

const HOUR = 60 * 60_000;
// History's default range, which the server resolves on its own clock.
const LAST_DAY = "range=24h";

// The alert item's metric: one series crossing its threshold while it fired.
const graph = {
  ok: true,
  available: true,
  range: "6h",
  query: "container_memory_working_set_bytes",
  from: NOW - 6 * HOUR,
  to: NOW,
  threshold: { op: ">", value: 536870912 },
  firing: { startsAt: NOW - HOUR, endsAt: NOW - 20 * 60_000 },
  series: [
    {
      labels: { pod: "transcoder-7d9f" },
      points: [
        { at: NOW - 6 * HOUR, value: 300_000_000 },
        { at: NOW - HOUR, value: 640_000_000 },
        { at: NOW, value: 400_000_000 },
      ],
    },
  ],
};

describe("each area's sections, in its figure's order", () => {
  test.each([
    ["/activity", ["Needs you", "Hermes is on it", "Upcoming", "Cluster", "Hermes"]],
    [
      "/cluster",
      ["Alert pipeline", "Nodes", "Ceph", "Firing by namespace", "Volume · 7 days", "Noisiest"],
    ],
    ["/history", ["Outcomes", "Time to resolve", "Noise rate"]],
    [
      "/hermes",
      [
        "Cron",
        "Cron incidents",
        "Recent approvals and answers",
        "Run · Disk usage",
        "Status",
        "Runbook · services",
        "Runbook · diagnostics",
      ],
    ],
    [
      "/items/item-9",
      ["Fixed", "Fix", "Timeline", "container_memory_working_set_bytes", "Past occurrences"],
    ],
    ["/settings", ["Account", "Services", "Notifications", "Urgency overrides"]],
  ])("%s", async (route, labels) => {
    stubApi(
      signedIn({
        "GET /actions/api/items/inbox": inbox(),
        "GET /actions/api/items/stats": stats,
        [`GET /actions/api/items/stats?${LAST_DAY}`]: stats,
        [`GET /actions/api/items?${LAST_DAY}&limit=100`]: {
          ok: true,
          count: 1,
          items: [fixed],
          days: [],
        },
        "GET /actions/api/items/item-9": {
          ok: true,
          item: fixed,
          events: [],
          fixes: fixed.fix ? [fixed.fix] : [],
          priorOccurrences: [priorOccurrence],
        },
        "GET /actions/api/items/item-9/graph?range=6h": graph,
      }),
    );

    renderApp(route);

    await waitFor(() => expect(sectionLabels()).toEqual(labels));
  });
});

test.each(["/activity", "/cluster"])(
  "%s shows the alert pipeline's state and its last Watchdog",
  async (route) => {
    stubApi(
      signedIn({ "GET /actions/api/items/inbox": inbox(), "GET /actions/api/items/stats": stats }),
    );

    renderApp(route);

    expect(await screen.findByText("Pipeline ok")).toBeInTheDocument();
    expect(screen.getByText(/2m ago/)).toBeInTheDocument();
  },
);

test("the mailbox opens a body-only message and marks it read", async () => {
  const source = { slug: "library", displayName: "Library" };
  const row = {
    id: "hold-1",
    source,
    title: "Library",
    hasTitle: false,
    bodyPreview: "Your hold is ready",
    receivedAt: NOW,
    unread: true,
  };
  const detail = {
    ...row,
    body: "Your hold is ready",
    links: [{ label: "Pickup details", url: "https://library.example/hold" }],
    delivery: { outcome: "sent" },
  };
  let unread = true;
  const { calls } = stubApi({
    ...signedIn({
      "GET /actions/api/me/messages": {
        ok: true,
        badge: 1,
        historyPending: false,
        messages: [row],
      },
    }),
    get "GET /actions/api/me/messages/hold-1"() {
      return { ok: true, message: { ...detail, unread } };
    },
    get "PUT /actions/api/me/messages/hold-1/read"() {
      unread = !(calls[calls.length - 1].body as { read: boolean }).read;
      return { ok: true, message: { ...detail, unread }, badge: unread ? 1 : 0 };
    },
  });
  const { queryClient } = renderApp("/");
  // The cached detail is from a previous visit; the server has since marked it unread.
  queryClient.setQueryData(["mailbox", "detail", row.id], { ...detail, unread: false, links: [] });
  await userEvent.click(await screen.findByRole("link", { name: /Your hold is ready/ }));
  expect(await screen.findByRole("link", { name: "Pickup details" })).toHaveAttribute(
    "href",
    "https://library.example/hold",
  );
  const writes = () => calls.filter((c) => c.method === "PUT").map((c) => c.body);
  await waitFor(() => expect(writes()).toEqual([{ read: true }]));
  await userEvent.click(screen.getByRole("button", { name: "Mark unread" }));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(screen.getByRole("button", { name: "Mark read" })).toBeInTheDocument();
  expect(writes()).toEqual([{ read: true }, { read: false }]);
});

describe("Mark all as read", () => {
  const row = (id: string, receivedAt: number) => ({
    id,
    source: { slug: "library", displayName: "Library" },
    title: `Notice ${id}`,
    hasTitle: true,
    bodyPreview: "",
    receivedAt,
    unread: true,
  });
  const listed = [row("new", NOW), row("old", NOW - 60_000)];
  // The server offers the request while anything is left to mark.
  const page = (unread: boolean, readAll?: object) => ({
    ok: true,
    badge: unread ? 5 : 3,
    historyPending: false,
    messages: listed.map((m) => ({ ...m, unread })),
    ...(unread ? { readAll } : {}),
  });
  const dots = () => screen.queryAllByLabelText("Unread").length;
  const writes = (calls: { method: string; body: unknown }[]) =>
    calls.filter((c) => c.method === "PUT").map((c) => c.body);

  test("sends the server's request, shows the listed messages read at once, and a refusal puts them back", async () => {
    let answer!: (reply: unknown) => void;
    const { calls } = stubApi({
      ...signedIn({ "GET /actions/api/me/messages": page(true, { before: NOW }) }),
      "PUT /actions/api/me/messages/read": new Promise((resolve) => {
        answer = resolve;
      }),
    });
    renderApp("/");
    await userEvent.click(await screen.findByRole("button", { name: "Mark all as read" }));

    expect(writes(calls)).toEqual([{ before: NOW }]);
    expect(dots()).toBe(0);
    expect(screen.getByText("3 unread")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();
    answer({ status: 400, body: { ok: false, error: "Invalid before" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid before");
    expect(dots()).toBe(2);
    expect(screen.getByText("5 unread")).toBeInTheDocument();
  });

  test("a message marked unread while Mark all as read is on its way is sent after it", async () => {
    let answer!: (reply: unknown) => void;
    const { calls } = stubApi({
      ...signedIn({ "GET /actions/api/me/messages": page(true, { before: NOW }) }),
      "PUT /actions/api/me/messages/read": new Promise((resolve) => {
        answer = resolve;
      }),
      "PUT /actions/api/me/messages/new/read": { status: 409, body: { ok: false, error: "Later" } },
    });
    renderApp("/");
    await userEvent.click(await screen.findByRole("button", { name: "Mark all as read" }));
    await userEvent.click(screen.getByRole("button", { name: "Actions for Notice new" }));
    await userEvent.click(screen.getByRole("button", { name: "Mark unread" }));

    expect(writes(calls)).toEqual([{ before: NOW }]);
    answer({ ok: true, badge: 3, changed: 2 });
    await waitFor(() => expect(writes(calls)).toEqual([{ before: NOW }, { read: false }]));
  });

  test("a lost answer stays unconfirmed until a list read from the server settles it", async () => {
    const readAll = { before: NOW, source: "library" };
    let landed = false;
    let listFails = false;
    const { calls } = stubApi({
      ...signedIn(),
      get "GET /actions/api/me/messages?source=library"() {
        return listFails ? { status: 502, body: "Bad gateway" } : page(!landed, readAll);
      },
      get "PUT /actions/api/me/messages/read"() {
        landed = listFails = true;
        return { status: 502, body: "Bad gateway" };
      },
    });
    const { queryClient } = renderApp("/?source=library");
    await userEvent.click(await screen.findByRole("button", { name: "Mark all as read" }));

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(writes(calls)).toEqual([readAll]);
    expect(dots()).toBe(0);
    expect(await screen.findAllByText("Waiting for Cowtail to confirm read status.")).toHaveLength(
      2,
    );
    listFails = false;
    await queryClient.invalidateQueries({ queryKey: ["mailbox"] });
    expect(await screen.findByText("3 unread")).toBeInTheDocument();
    expect(dots()).toBe(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

test("the mailbox marks each message with its item's status", async () => {
  const row = (title: string, itemStatus?: string) => ({
    id: title,
    source: { slug: "hermes", displayName: "Hermes" },
    title,
    hasTitle: true,
    bodyPreview: "",
    receivedAt: NOW,
    unread: false,
    ...(itemStatus ? { itemId: `item-${title}`, itemStatus } : {}),
  });
  stubApi(
    signedIn({
      "GET /actions/api/me/messages": {
        ok: true,
        badge: 0,
        historyPending: false,
        messages: [
          row("Restart ingress?", "needs_you"),
          row("Disk filling", "in_progress"),
          row("Backup finished", "handled"),
          row("Hold ready"),
        ],
      },
    }),
  );
  renderApp("/");
  const item = async (title: string) =>
    within((await screen.findByRole("link", { name: title })).closest("li")!);
  expect((await item("Restart ingress?")).getByRole("img", { name: "Needs you" })).toBeVisible();
  expect((await item("Disk filling")).getByRole("img", { name: "In progress" })).toBeVisible();
  expect((await item("Backup finished")).getByRole("img", { name: "Handled" })).toBeVisible();
  expect(
    (await item("Hold ready")).queryByRole("img", { name: /Needs you|In progress|Handled/ }),
  ).toBeNull();
});

const uncounted = {
  alertOnce: false,
  alertOnceOffered: false,
  notificationCount: 0,
  resendCount: 0,
};

// Library as the server lists it: notifications on, its counts and its mute menu's choices.
const libraryService = () => ({
  slug: "library",
  displayName: "Library",
  revision: 0,
  mode: "all",
  notificationsEnabled: true,
  allowUrgentWhileMuted: true,
  alertOnce: false,
  alertOnceOffered: true,
  notificationCount: 12,
  resendCount: 4,
  muteOptions: [
    { duration: "hour", until: NOW + 60 * 60_000 },
    { duration: "morning", until: new Date(2026, 10, 26, 8).getTime() },
    { duration: "indefinite" },
  ],
});
const library = libraryService();
const doorbell = { ...library, slug: "doorbell", displayName: "Doorbell", ...uncounted };
const SERVICES_ROUTE = "GET /actions/api/me/notification-preferences/services";
const LIBRARY_ROUTE = "PUT /actions/api/me/notification-preferences/services/library";

test("the Services filter asks the server for the busiest services and shows its order", async () => {
  stubApi({
    ...signedIn({
      [SERVICES_ROUTE]: { ok: true, services: [doorbell, library] },
      [`${SERVICES_ROUTE}?sort=notifications`]: { ok: true, services: [library, doorbell] },
    }),
  });
  renderApp("/settings");
  expect(await screen.findByText("12 notifications from Library, 4 re-sends")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await userEvent.selectOptions(screen.getByLabelText("Sort services"), "notifications");
  expect(await screen.findByRole("button", { name: "Remove sort filter" })).toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getAllByRole("switch", { name: /^Notifications for / }).map((s) => s.ariaLabel),
    ).toEqual(["Notifications for Library", "Notifications for Doorbell"]),
  );
});

test("Alert once shows only where the server offers it and saves as its own switch", async () => {
  const { calls } = stubApi({
    ...signedIn({
      [SERVICES_ROUTE]: { ok: true, services: [doorbell, library] },
      [LIBRARY_ROUTE]: {
        ok: true,
        service: { ...library, alertOnce: true, revision: 1 },
      },
    }),
  });
  renderApp("/settings");
  const alertOnce = await screen.findByRole("switch", { name: "Alert once for Library" });
  expect(screen.queryByRole("switch", { name: "Alert once for Doorbell" })).toBeNull();

  await userEvent.click(alertOnce);
  await waitFor(() =>
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { field: "alertOnce", enabled: true },
    ]),
  );
});

describe("workload mutes", () => {
  const SERVICES = SERVICES_ROUTE.replace("GET ", "");
  const workload = { key: "/media/deployment/transcoder", name: "media/transcoder" };
  const muted = { ...workload, notificationsEnabled: false };
  const alertmanager = {
    slug: "alertmanager",
    displayName: "Alertmanager",
    notificationsEnabled: true,
    allowUrgentWhileMuted: true,
    mode: "all",
    ...uncounted,
    muteOptions: [{ duration: "indefinite" }],
  };

  // Each PUT answers with the service as the request leaves it, one revision on, and a message
  // about the workload reads its state from the service.
  function stubServices(mutedWorkloads: (typeof muted)[], message?: Record<string, unknown>) {
    let service = { ...alertmanager, revision: 1, mutedWorkloads };
    const state = () => ({ ...workload, notificationsEnabled: !service.mutedWorkloads.length });
    const stub = stubApi({
      ...signedIn(),
      get [`GET ${SERVICES}`]() {
        return { ok: true, services: [service] };
      },
      get [`PUT ${SERVICES}/alertmanager`]() {
        const { enabled } = stub.calls.at(-1)!.body as { enabled: boolean };
        service = {
          ...service,
          revision: service.revision + 1,
          mutedWorkloads: enabled ? [] : [muted],
        };
        return { ok: true, service, workload: state() };
      },
      get "GET /actions/api/me/messages/crash"() {
        return { ok: true, message: { ...message, workload: state() } };
      },
      get "PUT /actions/api/me/messages/crash/read"() {
        return { ok: true, message: { ...message, workload: state() }, badge: 0 };
      },
    });
    return () =>
      stub.calls
        .filter((c) => `${c.method} ${c.path}` === `PUT ${SERVICES}/alertmanager`)
        .map((c) => c.body);
  }

  test("a message mutes its workload alone, and Undo unmutes it", async () => {
    const detail = {
      id: "crash",
      source: { slug: "alertmanager", displayName: "Alertmanager" },
      title: "KubeDeploymentReplicasMismatch",
      hasTitle: true,
      bodyPreview: "Replicas",
      body: "Replicas",
      links: [],
      receivedAt: NOW,
      unread: false,
      delivery: { outcome: "sent" },
    };
    const writes = stubServices([], detail);
    renderApp("/messages/crash");
    await userEvent.click(await screen.findByRole("button", { name: "Mute media/transcoder" }));
    expect(
      await screen.findByRole("button", { name: "Unmute media/transcoder" }),
    ).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole("button", { name: "Undo change to media/transcoder" }),
    );

    expect(
      await screen.findByRole("button", { name: "Mute media/transcoder" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute Alertmanager" })).toBeInTheDocument();
    expect(writes()).toEqual([
      { field: "notificationsEnabled", enabled: false, workload: workload.key },
      { field: "notificationsEnabled", enabled: true, workload: workload.key, expectedRevision: 2 },
    ]);
  });

  test("a workload mute with no answer keeps showing until a read confirms it", async () => {
    const message = {
      id: "crash",
      source: { slug: "alertmanager", displayName: "Alertmanager" },
      title: "KubeDeploymentReplicasMismatch",
      hasTitle: true,
      bodyPreview: "Replicas",
      body: "Replicas",
      links: [],
      receivedAt: NOW,
      unread: false,
      delivery: { outcome: "sent" },
      workload: { ...workload, notificationsEnabled: true },
    };
    const unavailable = { status: 503, body: { ok: false, error: "Unavailable" } };
    // Once the mute is sent, nothing answers.
    let sent = false;
    stubApi({
      ...signedIn(),
      [`GET ${SERVICES}`]: { ok: true, services: [{ ...alertmanager, revision: 1 }] },
      get [`PUT ${SERVICES}/alertmanager`]() {
        sent = true;
        return unavailable;
      },
      get "GET /actions/api/me/messages/crash"() {
        return sent ? unavailable : { ok: true, message };
      },
      "PUT /actions/api/me/messages/crash/read": { ok: true, message, badge: 0 },
    });
    const { queryClient } = renderApp("/messages/crash");
    await userEvent.click(await screen.findByRole("button", { name: "Mute media/transcoder" }));

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.getByRole("button", { name: "Unmute media/transcoder" })).toBeInTheDocument();
  });

  test("a mark-read answer from before a workload mute cannot bring the old state back", async () => {
    const message = {
      id: "crash",
      source: { slug: "alertmanager", displayName: "Alertmanager" },
      title: "KubeDeploymentReplicasMismatch",
      hasTitle: true,
      bodyPreview: "Replicas",
      body: "Replicas",
      links: [],
      receivedAt: NOW,
      unread: true,
      delivery: { outcome: "sent" },
      workload: { ...workload, notificationsEnabled: true },
    };
    let answerRead: (answer: unknown) => void = () => {};
    const readAnswer = new Promise((resolve) => (answerRead = resolve));
    let sent = false;
    stubApi({
      ...signedIn(),
      [`GET ${SERVICES}`]: { ok: true, services: [{ ...alertmanager, revision: 1 }] },
      get [`PUT ${SERVICES}/alertmanager`]() {
        sent = true;
        return {
          ok: true,
          service: { ...alertmanager, revision: 2, mutedWorkloads: [muted] },
          workload: muted,
        };
      },
      // After the mute, the page cannot be read again.
      get "GET /actions/api/me/messages/crash"() {
        return sent
          ? { status: 503, body: { ok: false, error: "Unavailable" } }
          : { ok: true, message };
      },
      "PUT /actions/api/me/messages/crash/read": readAnswer,
    });
    const { queryClient } = renderApp("/messages/crash");
    await userEvent.click(await screen.findByRole("button", { name: "Mute media/transcoder" }));
    await screen.findByRole("button", { name: "Unmute media/transcoder" });
    answerRead({ ok: true, message: { ...message, unread: false }, badge: 0 });

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.getByRole("button", { name: "Unmute media/transcoder" })).toBeInTheDocument();
  });

  test("Settings unmutes a muted workload under its service, and Undo mutes it again", async () => {
    const writes = stubServices([muted]);
    renderApp("/settings");
    await userEvent.click(
      await screen.findByRole("switch", { name: "Notifications for media/transcoder" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Undo change to media/transcoder" }),
    );

    expect(
      await screen.findByRole("switch", { name: "Notifications for media/transcoder" }),
    ).not.toBeChecked();
    expect(writes()).toEqual([
      { field: "notificationsEnabled", enabled: true, workload: workload.key },
      {
        field: "notificationsEnabled",
        enabled: false,
        workload: workload.key,
        expectedRevision: 2,
      },
    ]);
  });
});

test("a refused sender mute restores the confirmed switch and shows its error", async () => {
  let refuse: ((r: unknown) => void) | undefined;
  const { calls } = stubApi({
    ...signedIn({ [SERVICES_ROUTE]: { ok: true, services: [libraryService()] } }),
    get [LIBRARY_ROUTE]() {
      return new Promise((resolve) => {
        refuse = resolve;
      });
    },
  });
  renderApp("/settings");
  const toggle = await screen.findByRole("switch", { name: "Notifications for Library" });
  await userEvent.click(toggle);
  const menu = screen.getByRole("dialog", { name: "Mute Library" });
  expect(within(menu).getByRole("button", { name: /For 1 hour/ })).toHaveTextContent("Today 13:00");
  await userEvent.click(within(menu).getByRole("button", { name: /For 1 hour/ }));
  expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(screen.getByText("Until Today 13:00")).toBeInTheDocument();
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
    field: "notificationsEnabled",
    enabled: false,
    duration: "hour",
  });
  expect(screen.getByRole("switch", { name: "Allow urgent alerts for Library" })).toBeChecked();
  await waitFor(() => expect(refuse).toBeDefined());
  refuse!({ status: 403, body: { ok: false, error: "Setting refused" } });
  expect(await screen.findByText("Setting refused")).toBeInTheDocument();
  expect(toggle).toBeChecked();
});

test.each([true, false])(
  "an uncertain sender switch keeps its intent until a successful read confirms notificationsEnabled=%s",
  async (confirmed) => {
    const source = libraryService();
    let unavailable = false;
    const { calls } = stubApi({
      ...signedIn(),
      get "GET /actions/api/me/notification-preferences/services"() {
        if (unavailable) throw new TypeError("Cannot refresh sender");
        return { ok: true, services: [source] };
      },
      get "PUT /actions/api/me/notification-preferences/services/library"() {
        unavailable = true;
        throw new TypeError("Save response lost");
      },
    });
    const { queryClient } = renderApp("/settings");
    const toggle = await screen.findByRole("switch", { name: "Notifications for Library" });
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole("button", { name: "Until I turn it back on" }));
    await screen.findByText("Cannot refresh sender");
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Allow urgent alerts for Library" })).toBeChecked();
    unavailable = false;
    source.notificationsEnabled = confirmed;
    source.mode = confirmed ? "all" : "urgent_only";
    await queryClient.invalidateQueries({ queryKey: ["senders"] });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", String(confirmed)));
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  },
);

describe("a Settings row is its name and its control", () => {
  const section = (name: string) =>
    screen.getByRole("heading", { level: 2, name }).closest("section")!;

  test("the Notifications rows hold their names alone, with no sentence under any", async () => {
    stubApi(signedIn());
    renderApp("/settings");
    await screen.findByRole("switch", { name: "Daily roundup" });
    expect(section("Notifications")).toHaveTextContent(
      /^NotificationsQuiet hoursRequire Face ID for approvalsDaily roundup$/,
    );
  });

  test("a muted service says neither its mode nor that it is muted, and offers Allow urgent alerts", async () => {
    const urgentOnly = { ...library, notificationsEnabled: false, mode: "urgent_only" };
    const muted = { ...doorbell, notificationsEnabled: false, mode: "muted" };
    stubApi(signedIn({ [SERVICES_ROUTE]: { ok: true, services: [urgentOnly, muted] } }));
    renderApp("/settings");
    await screen.findByRole("switch", { name: "Notifications for Doorbell" });
    expect(screen.getAllByText("Allow urgent alerts", { exact: true })).toHaveLength(2);
    expect(screen.queryByText("Urgent only")).toBeNull();
    expect(screen.queryByText("Muted")).toBeNull();
  });

  test.each([
    ["service counts", "in the last 7 days"],
    ["quiet hours", "Holds back today pushes between these times. now always pushes."],
    ["Face ID for approvals", "need Face ID, so only the iOS app sends them"],
    ["urgency overrides", "its own urgency: factory, or hermes:failure"],
  ])(
    "what %s does opens from its question mark with Enter and closes with Escape",
    async (topic, text) => {
      stubApi(signedIn());
      renderApp("/settings");
      await screen.findByRole("switch", { name: "Daily roundup" });
      const help = screen.getByRole("button", { name: `About ${topic}` });
      // jsdom draws no native popover, so the note is found through the button that controls it.
      const note = () => document.getElementById(help.getAttribute("aria-controls") ?? "");
      help.focus();
      await userEvent.keyboard("{Enter}");
      expect(help).toHaveAttribute("aria-expanded", "true");
      expect(note()).toHaveTextContent(text);
      await userEvent.keyboard("{Escape}");
      expect(note()).toBeNull();
      expect(help).toHaveAttribute("aria-expanded", "false");
      expect(help).toHaveFocus();
    },
  );
});

describe("the message page", () => {
  const message = {
    id: "hold",
    source: { slug: "library", displayName: "Library" },
    title: "Pickup",
    hasTitle: true,
    bodyPreview: "Ready",
    receivedAt: NOW,
    unread: false,
    body: "Ready",
    links: [],
    delivery: { outcome: "suppressed", reason: "source_muted" },
  };
  const routes = () =>
    signedIn({
      [SERVICES_ROUTE]: { ok: true, services: [libraryService()] },
      "GET /actions/api/me/messages/hold": { ok: true, message },
      "PUT /actions/api/me/messages/hold/read": { ok: true, message, badge: 0 },
    });

  test("marks the status of its item", async () => {
    stubApi({
      ...routes(),
      "GET /actions/api/me/messages/hold": {
        ok: true,
        message: { ...message, itemId: "item-1", itemStatus: "needs_you" },
      },
    });
    renderApp("/messages/hold");
    expect(await screen.findByRole("img", { name: "Needs you" })).toBeVisible();
  });

  test("says how the message was delivered", async () => {
    stubApi(routes());
    renderApp("/messages/hold");
    expect(await screen.findByRole("heading", { name: "Pickup" })).toBeInTheDocument();
    expect(screen.getByText("Saved quietly · Library is muted")).toBeInTheDocument();
  });

  test("mutes its sender until the chosen time", async () => {
    const { calls } = stubApi({
      ...routes(),
      get [LIBRARY_ROUTE]() {
        return new Promise(() => {});
      },
    });
    renderApp("/messages/hold");
    await userEvent.click(await screen.findByRole("button", { name: "Mute Library" }));
    await userEvent.click(screen.getByRole("button", { name: /Until tomorrow morning/ }));
    expect(screen.getByText("Until Thu 08:00")).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith("/services/library"))?.body).toEqual({
      field: "notificationsEnabled",
      enabled: false,
      duration: "morning",
    });
  });
  test("puts back a timed mute's end when an unmute is undone", async () => {
    const morning = new Date(2026, 10, 26, 8).getTime();
    let service: object = {
      ...libraryService(),
      notificationsEnabled: false,
      mode: "urgent_only",
      mutedUntil: morning,
    };
    let saves = 0;
    const { calls } = stubApi({
      ...signedIn({
        "GET /actions/api/me/messages/hold": { ok: true, message },
        "PUT /actions/api/me/messages/hold/read": { ok: true, message, badge: 0 },
      }),
      get [SERVICES_ROUTE]() {
        return { ok: true, services: [service] };
      },
      get [LIBRARY_ROUTE]() {
        if (saves++) return new Promise(() => {});
        service = { ...libraryService(), revision: 1 };
        return { ok: true, service };
      },
    });
    renderApp("/messages/hold");
    await userEvent.click(await screen.findByRole("button", { name: "Unmute Library" }));
    await userEvent.click(await screen.findByRole("button", { name: "Undo change to Library" }));
    expect(screen.getByText("Until Thu 08:00")).toBeInTheDocument();
    expect(calls.filter((c) => c.path.endsWith("/services/library")).at(-1)?.body).toEqual({
      field: "notificationsEnabled",
      enabled: false,
      mutedUntil: morning,
      expectedRevision: 1,
    });
  });

  test("of an item shows where the item stands, its findings, timeline and actions in place", async () => {
    stubApi({
      ...routes(),
      "GET /actions/api/me/messages/hold": {
        ok: true,
        message: { ...message, itemId: "item-9", links: [{ label: "Pickup", url: "https://x" }] },
      },
      "GET /actions/api/items/item-9": {
        ok: true,
        item: item({
          id: "item-9",
          standing: "investigating",
          investigationResult: { rootCause: "OOMKilled 4 times", action: "Raised the limit" },
          availableActions: [{ type: "ack" }],
        }),
        events: [
          { id: "e-1", itemId: "item-9", at: NOW, type: "created", actor: "am", payload: {} },
        ],
      },
    });
    renderApp("/messages/hold");

    expect(
      await screen.findByRole("heading", { level: 2, name: "Hermes is investigating" }),
    ).toBeInTheDocument();
    expect(screen.getByText("OOMKilled 4 times")).toBeInTheDocument();
    expect(screen.getByText("Raised the limit")).toBeInTheDocument();
    expect(screen.getByText("Arrived")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Acknowledge" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Item details|Pickup/ })).not.toBeInTheDocument();
  });
});

test("an uncertain read marker survives a failed mailbox refresh", async () => {
  const row = {
    id: "hold",
    source: { slug: "library", displayName: "Library" },
    title: "Pickup",
    hasTitle: true,
    bodyPreview: "Ready",
    receivedAt: NOW,
    unread: true,
  };
  let unavailable = false;
  const { calls } = stubApi({
    ...signedIn(),
    get "GET /actions/api/me/messages"() {
      if (unavailable) throw new TypeError("Mailbox refresh failed");
      return { ok: true, badge: 1, historyPending: false, messages: [row] };
    },
    get "PUT /actions/api/me/messages/hold/read"() {
      unavailable = true;
      throw new TypeError("Lost read receipt");
    },
  });
  const { queryClient } = renderApp("/");
  await userEvent.click(await screen.findByRole("button", { name: "Actions for Pickup" }));
  await userEvent.click(screen.getByRole("button", { name: "Mark read" }));
  await screen.findByText("Mailbox refresh failed");
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(screen.getByRole("button", { name: "Mark unread" })).toBeInTheDocument();
  unavailable = false;
  await queryClient.invalidateQueries({ queryKey: ["mailbox"] });
  expect(await screen.findByRole("button", { name: "Mark read" })).toBeInTheDocument();
  expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
});

describe("acting from Home", () => {
  const approval = item({
    id: "approval-1",
    kind: "approval",
    title: "Restart ingress in edge?",
    body: "kubectl rollout restart deploy/ingress -n edge",
    actions: [{ type: "approve" }, { type: "deny" }],
    availableActions: [{ type: "approve" }, { type: "deny" }],
  });
  const question = item({
    id: "question-1",
    kind: "question",
    title: "Rebalance now or wait?",
    availableActions: [{ type: "choose", options: ["Rebalance now", "Wait"] }, { type: "reply" }],
  });
  const alert = item({
    id: "alert-1",
    occurrenceCount: 6,
    availableActions: [{ type: "ack" }, { type: "snooze" }],
  });
  const routes = () =>
    signedIn({ "GET /actions/api/items/inbox": inbox({ needsYou: [approval, question, alert] }) });

  test("every action is an icon button with a name and a tooltip; only a choice's options are words", async () => {
    stubApi(routes());

    renderApp("/activity");

    const needsYou = (await screen.findByText("Restart ingress in edge?")).closest("section")!;
    const buttons = within(needsYou).getAllByRole("button");
    expect(buttons.map((button) => [button.getAttribute("aria-label"), button.title])).toEqual([
      ["Approve", "Approve"],
      ["Deny", "Deny"],
      [null, ""],
      [null, ""],
      ["Reply", "Reply"],
      ["Acknowledge", "Acknowledge"],
      ["Snooze", "Snooze"],
    ]);
    expect(
      buttons.filter((button) => button.textContent).map((button) => button.textContent),
    ).toEqual(["Rebalance now", "Wait"]);
  });

  test.each([
    ["approval-1", "Approve", [], { type: "approve" }],
    ["approval-1", "Deny", [], { type: "deny" }],
    ["question-1", "Wait", [], { type: "choose", option: "Wait" }],
    [
      "question-1",
      "Reply",
      ["Reply:Rebalance on Friday", "Send reply"],
      { type: "reply", text: "Rebalance on Friday" },
    ],
    ["alert-1", "Acknowledge", [], { type: "ack" }],
  ])("%s: %s posts the owner's action", async (id, name, follow, body) => {
    const { calls } = stubApi({
      ...routes(),
      [`POST /actions/api/me/items/${id}/actions`]: { ok: true, item: item({ id }) },
    });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name }));
    for (const step of follow) {
      const [label, text] = step.split(":");
      if (text) await userEvent.type(screen.getByRole("textbox", { name: label }), text);
      else await userEvent.click(screen.getByRole("button", { name: label }));
    }

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        { method: "POST", path: `/actions/api/me/items/${id}/actions`, body },
      ]),
    );
  });

  test("a script action is its label beside a play glyph, and runs the script for the item once confirmed", async () => {
    const failure = item({
      id: "failure-1",
      source: "cowtail",
      kind: "failure",
      title: "Gateway is not answering",
      availableActions: [
        {
          type: "run",
          scriptId: "gateway-restart",
          label: "Restart Hermes gateway",
          confirmText: "Restart the Hermes gateway?",
          needsAuth: false,
        },
      ],
    });
    const { calls } = stubApi(
      signedIn({
        "GET /actions/api/items/inbox": inbox({ needsYou: [failure] }),
        "POST /actions/api/me/runbook/runs": {
          ok: true,
          run: { ...recentRuns[0], itemId: "failure-1" },
        },
      }),
    );
    renderApp("/activity");

    const button = await screen.findByRole("button", { name: "Restart Hermes gateway" });
    expect(button.querySelector("svg")).not.toBeNull();
    await userEvent.click(button);
    await userEvent.click(
      within(screen.getByRole("dialog", { name: "Run Restart Hermes gateway" })).getByRole(
        "button",
        { name: "Run" },
      ),
    );

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          path: "/actions/api/me/runbook/runs",
          body: {
            requestId: expect.any(String),
            scriptId: "gateway-restart",
            itemId: "failure-1",
            confirmed: true,
          },
        },
      ]),
    );
  });

  test("an approval that needs Face ID is left to the iOS app", async () => {
    stubApi(
      signedIn({
        "GET /actions/api/items/inbox": inbox({
          needsYou: [{ ...approval, approvalNeedsAuth: true }],
        }),
      }),
    );

    renderApp("/activity");

    const approve = await screen.findByRole("button", {
      name: "Approve in the iOS app, with Face ID",
    });
    const deny = screen.getByRole("button", { name: "Deny in the iOS app, with Face ID" });
    expect([approve, deny].map((button) => button.hasAttribute("disabled"))).toEqual([true, true]);
  });

  const timeZone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const SNOOZE_OPTIONS = `GET /actions/api/me/snooze-options?timeZone=${timeZone}`;
  const tomorrow = new Date(2030, 0, 2, 9, 0).getTime();
  const options = {
    ok: true,
    options: [
      { preset: "1h", until: new Date(2030, 0, 1, 10, 41).getTime() },
      { preset: "4h", until: new Date(2030, 0, 1, 13, 41).getTime() },
      { preset: "tomorrow", until: tomorrow },
      { preset: "next_monday", until: new Date(2030, 0, 7, 9, 0).getTime() },
    ],
  };

  test("Snooze opens the server's four presets, each with its time, then a custom time", async () => {
    stubApi({ ...routes(), [SNOOZE_OPTIONS]: options });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Snooze" }));

    const picker = screen.getByRole("dialog", { name: "Snooze until" });
    await within(picker).findByText("Next Monday");
    expect(
      within(picker)
        .getAllByRole("button")
        .map((button) => [...button.children].map((part) => part.textContent)),
    ).toEqual([
      ["1 hour", "01 Jan 10:41"],
      ["4 hours", "01 Jan 13:41"],
      ["Tomorrow", "02 Jan 09:00"],
      ["Next Monday", "07 Jan 09:00"],
      [""],
    ]);
    expect(within(picker).getByLabelText("Custom")).toHaveAttribute("type", "datetime-local");
  });

  test("a preset posts the time the server gave it", async () => {
    const { calls } = stubApi({
      ...routes(),
      [SNOOZE_OPTIONS]: options,
      "POST /actions/api/me/items/alert-1/actions": { ok: true, item: alert },
    });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Snooze" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Tomorrow/ }));

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          path: "/actions/api/me/items/alert-1/actions",
          body: { type: "snooze", until: tomorrow },
        },
      ]),
    );
  });

  test("a custom snooze posts the local time the owner entered", async () => {
    const { calls } = stubApi({
      ...routes(),
      [SNOOZE_OPTIONS]: options,
      "POST /actions/api/me/items/alert-1/actions": { ok: true, item: alert },
    });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Snooze" }));
    await userEvent.type(screen.getByLabelText("Custom"), "2030-01-02T09:00");
    await userEvent.click(screen.getByRole("button", { name: "Snooze until this time" }));

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          path: "/actions/api/me/items/alert-1/actions",
          body: { type: "snooze", until: new Date(2030, 0, 2, 9, 0).getTime() },
        },
      ]),
    );
  });

  test("a snooze moves the item into Upcoming before the server answers", async () => {
    stubApi({
      ...routes(),
      [SNOOZE_OPTIONS]: options,
      "POST /actions/api/me/items/alert-1/actions": new Promise(() => {}),
    });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Snooze" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Tomorrow/ }));

    const upcoming = screen.getByRole("heading", { name: /Upcoming/ }).closest("section")!;
    expect(within(upcoming).getByText("KubePodCrashLooping")).toBeInTheDocument();
    expect(within(upcoming).getByText("02 Jan 09:00")).toBeInTheDocument();
    expect(within(upcoming).getByRole("button", { name: "Unsnooze" })).toBeInTheDocument();
  });
});

describe("overlapping snoozes", () => {
  const first = item({
    id: "first-1",
    title: "First alert",
    availableActions: [{ type: "snooze" }],
  });
  const second = item({
    id: "second-1",
    title: "Second alert",
    availableActions: [{ type: "snooze" }],
  });
  const timeZone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const section = (label: RegExp) =>
    screen.getByRole("heading", { name: label }).closest("section")!;
  const snooze = async (title: string) => {
    const row = (await screen.findByText(title)).closest<HTMLElement>("div.flex")!;
    await userEvent.click(within(row).getByRole("button", { name: "Snooze" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Tomorrow/ }));
  };

  test("a refusal puts back only its own item, and a write still in flight keeps its place", async () => {
    let refuseFirst!: (reply: unknown) => void;
    stubApi({
      ...signedIn({ "GET /actions/api/items/inbox": inbox({ needsYou: [first, second] }) }),
      [`GET /actions/api/me/snooze-options?timeZone=${timeZone}`]: {
        ok: true,
        options: [
          { preset: "1h", until: new Date(2030, 0, 1, 10, 41).getTime() },
          { preset: "4h", until: new Date(2030, 0, 1, 13, 41).getTime() },
          { preset: "tomorrow", until: new Date(2030, 0, 2, 9, 0).getTime() },
          { preset: "next_monday", until: new Date(2030, 0, 7, 9, 0).getTime() },
        ],
      },
      "POST /actions/api/me/items/first-1/actions": new Promise((resolve) => {
        refuseFirst = resolve;
      }),
      "POST /actions/api/me/items/second-1/actions": new Promise(() => {}),
    });
    renderApp("/activity");

    await snooze("First alert");
    await snooze("Second alert");
    refuseFirst({ status: 409, body: { ok: false, error: "Item is closed" } });

    expect(await within(section(/Needs you/)).findByRole("alert")).toHaveTextContent(
      "Item is closed",
    );
    expect(within(section(/Needs you/)).getByText("First alert")).toBeInTheDocument();
    expect(within(section(/Upcoming/)).getByText("Second alert")).toBeInTheDocument();
  });
});

describe("Upcoming on Home", () => {
  const snoozed = item({
    id: "snoozed-1",
    state: "snoozed",
    needsOwner: false,
    needsOwnerWhenOpen: true,
    title: "CephOSDNearFull",
    availableActions: [{ type: "ack" }, { type: "unsnooze" }],
    snoozedUntil: new Date(2030, 0, 2, 9, 0).getTime(),
  });
  const routes = () => signedIn({ "GET /actions/api/items/inbox": inbox({ upcoming: [snoozed] }) });
  const section = (label: RegExp) =>
    screen.getByRole("heading", { name: label }).closest("section")!;

  test("lists each snoozed item's return time, and Unsnooze posts unsnooze", async () => {
    const { calls } = stubApi({
      ...routes(),
      "POST /actions/api/me/items/snoozed-1/actions": { ok: true, item: snoozed },
    });
    renderApp("/activity");

    const upcoming = (await screen.findByText("CephOSDNearFull")).closest("section")!;
    expect(within(upcoming).getByText("02 Jan 09:00")).toBeInTheDocument();
    await userEvent.click(within(upcoming).getByRole("button", { name: "Unsnooze" }));

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          path: "/actions/api/me/items/snoozed-1/actions",
          body: { type: "unsnooze" },
        },
      ]),
    );
  });

  test("a snoozed item shows Unsnooze only when the server offers it", async () => {
    const held = item({
      ...snoozed,
      id: "snoozed-2",
      title: "Reminder the server holds",
      availableActions: [{ type: "ack" }],
    });
    stubApi(signedIn({ "GET /actions/api/items/inbox": inbox({ upcoming: [snoozed, held] }) }));
    renderApp("/activity");

    const row = (title: string) =>
      screen.getByText(title).closest<HTMLElement>("div.flex.flex-wrap")!;
    await screen.findByText("Reminder the server holds");
    expect(within(row("CephOSDNearFull")).getAllByRole("button")).toHaveLength(1);
    expect(within(row("CephOSDNearFull")).getByRole("button", { name: "Unsnooze" })).toBeVisible();
    expect(within(row("Reminder the server holds")).queryAllByRole("button")).toEqual([]);
  });

  test("Unsnooze moves the item to the section the server said it returns to, before it answers", async () => {
    stubApi({ ...routes(), "POST /actions/api/me/items/snoozed-1/actions": new Promise(() => {}) });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Unsnooze" }));

    expect(within(section(/Needs you/)).getByText("CephOSDNearFull")).toBeInTheDocument();
    expect(within(section(/Upcoming/)).queryByText("CephOSDNearFull")).not.toBeInTheDocument();
  });

  test("an inbox reread while the unsnooze is on its way keeps the item where it moved", async () => {
    stubApi({ ...routes(), "POST /actions/api/me/items/snoozed-1/actions": new Promise(() => {}) });
    const { queryClient } = renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Unsnooze" }));
    await queryClient.refetchQueries({ queryKey: ["inbox"] });

    // The reread inbox is what the page renders next.
    const shown = queryClient.getQueryData<ItemInboxResponse>(["inbox"])!;
    expect([shown.needsYou, shown.upcoming].map((list) => list?.map((entry) => entry.id))).toEqual([
      ["snoozed-1"],
      [],
    ]);
  });

  test("a second action on an item waits for the first one's reply before it is sent", async () => {
    let answerUnsnooze!: (reply: unknown) => void;
    const { calls } = stubApi({
      ...routes(),
      "POST /actions/api/me/items/snoozed-1/actions": new Promise((resolve) => {
        answerUnsnooze = resolve;
      }),
    });
    renderApp("/activity");
    const posts = () => calls.filter((call) => call.method === "POST").map((call) => call.body);

    await userEvent.click(await screen.findByRole("button", { name: "Unsnooze" }));
    await userEvent.click(
      within(section(/Needs you/)).getByRole("button", { name: "Acknowledge" }),
    );

    expect(posts()).toEqual([{ type: "unsnooze" }]);
    answerUnsnooze({ ok: true, item: { ...snoozed, state: "open", snoozedUntil: undefined } });
    await waitFor(() => expect(posts()).toEqual([{ type: "unsnooze" }, { type: "ack" }]));
  });

  test("a refused unsnooze puts the item back in Upcoming and says why", async () => {
    stubApi({
      ...routes(),
      "POST /actions/api/me/items/snoozed-1/actions": {
        status: 409,
        body: { ok: false, error: "Item is not snoozed" },
      },
    });
    renderApp("/activity");

    await userEvent.click(await screen.findByRole("button", { name: "Unsnooze" }));

    const upcoming = section(/Upcoming/);
    expect(await within(upcoming).findByRole("alert")).toHaveTextContent("Item is not snoozed");
    expect(within(upcoming).getByText("CephOSDNearFull")).toBeInTheDocument();
  });
});

describe("maintenance windows", () => {
  const running = maintenanceWindow();
  const routes = (windows = [running]) =>
    signedIn({
      "GET /actions/api/items/inbox": inbox(),
      [MAINTENANCE]: { ok: true, active: windows, recent: [], sourceChoices: ["cron", "hermes"] },
    });
  const banner = async () =>
    (await screen.findByText("Cluster upgrade")).closest("div.rounded-lg") as HTMLElement;

  test("a running window's banner sits above Needs you with what it silences and the time left", async () => {
    stubApi(routes());
    renderApp("/activity");

    const shown = await banner();
    expect(shown).toHaveTextContent("All alerts silenced · 42m left");
    expect(
      shown.compareDocumentPosition(screen.getByRole("heading", { name: /Needs you/ })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("a window Alertmanager did not silence says so in its banner", async () => {
    stubApi(routes([{ ...running, silenceIds: [], silenceError: "Alertmanager answered 503" }]));
    renderApp("/activity");

    expect(within(await banner()).getByRole("alert")).toHaveTextContent(
      "Alertmanager did not silence these alerts: Alertmanager answered 503",
    );
  });

  test("End window hides the banner before the server answers", async () => {
    const { calls } = stubApi({
      ...routes(),
      "POST /actions/api/me/maintenance-windows/window-1/end": new Promise(() => {}),
    });
    renderApp("/activity");

    await userEvent.click(within(await banner()).getByRole("button", { name: "End window" }));

    expect(screen.queryByText("Cluster upgrade")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
      "/actions/api/me/maintenance-windows/window-1/end",
    ]);
  });

  test("a refused End window brings the banner back and says why", async () => {
    stubApi({
      ...routes(),
      "POST /actions/api/me/maintenance-windows/window-1/end": {
        status: 404,
        body: { ok: false, error: "Maintenance window not found" },
      },
    });
    renderApp("/activity");

    await userEvent.click(within(await banner()).getByRole("button", { name: "End window" }));

    expect(await screen.findByText("Maintenance window not found")).toBeInTheDocument();
    expect(screen.getByText("Cluster upgrade")).toBeInTheDocument();
  });

  test("the wrench's dialog starts a window named by its length with the chosen scope", async () => {
    const started = maintenanceWindow({
      id: "window-2",
      title: "Disk swap",
      matchers: [{ label: "namespace", value: "media" }],
      sources: ["hermes"],
      allAlerts: false,
      heldSources: ["hermes"],
      endsAt: NOW + 120 * 60_000,
    });
    // The list serves the started window once the POST has made it.
    let active: (typeof started)[] = [];
    const { calls } = stubApi({
      ...routes([]),
      get [MAINTENANCE]() {
        return { ok: true, active, recent: [], sourceChoices: ["cron", "hermes"] };
      },
      get "POST /actions/api/me/maintenance-windows"() {
        active = [started];
        return { ok: true, window: started };
      },
    });
    renderApp("/activity");

    await userEvent.click(
      await screen.findByRole("button", { name: "Start a maintenance window" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Maintenance window" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Title" }), "Disk swap");
    await userEvent.click(within(dialog).getByRole("radio", { name: "2h" }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "A namespace" }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Namespace" }), "media");
    await userEvent.click(await within(dialog).findByRole("button", { name: "hermes" }));
    expect(within(dialog).getByText("Cowtail's own watchdog items still push.")).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Start 2h window" }));

    expect(await screen.findByText("Disk swap")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Maintenance window" })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([
      {
        title: "Disk swap",
        durationMs: 2 * 60 * 60_000,
        matchers: [{ label: "namespace", value: "media" }],
        sources: ["hermes"],
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ]);
  });

  test("a History row recorded during a window carries a wrench", async () => {
    const held = item({ id: "held-1", title: "Held alert", maintenanceWindowId: "window-1" });
    const plain = item({ id: "plain-1", title: "Plain alert" });
    stubApi(
      signedIn({
        [`GET /actions/api/items/stats?${LAST_DAY}`]: stats,
        [`GET /actions/api/items?${LAST_DAY}&limit=100`]: {
          ok: true,
          count: 2,
          items: [held, plain],
          days: [],
        },
      }),
    );
    renderApp("/history");

    const row = (title: string) => screen.getByText(title).closest("tr")!;
    await screen.findByText("Held alert");
    expect(
      [row("Held alert"), row("Plain alert")].map(
        (tr) => within(tr).queryAllByText("Recorded during a maintenance window").length,
      ),
    ).toEqual([1, 0]);
  });
});

describe("History's filter", () => {
  const historyRoutes = (query: string) =>
    signedIn({
      "GET /actions/api/items/sources": { ok: true, sources: ["alertmanager", "hermes"] },
      [`GET /actions/api/items/stats${query ? `?${query}` : ""}`]: stats,
      [`GET /actions/api/items?${query ? `${query}&` : ""}limit=100`]: {
        ok: true,
        count: 1,
        items: [fixed],
        days: [{ date: "2026-11-23", count: 1 }],
      },
    });
  const address = () => screen.getByTestId("address").textContent;

  test("choosing a source adds its chip and its parameter, and removing the chip removes both", async () => {
    const { calls } = stubApi({
      ...historyRoutes(LAST_DAY),
      ...historyRoutes(`source=alertmanager&${LAST_DAY}`),
    });
    renderApp("/history");

    await userEvent.click(await screen.findByRole("button", { name: "Filter" }));
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Source" }),
      "alertmanager",
    );

    expect(await screen.findByText("source: alertmanager")).toBeInTheDocument();
    expect(address()).toBe("/history?source=alertmanager");
    await waitFor(() =>
      expect(calls.map((call) => call.path)).toContain(
        `/actions/api/items?source=alertmanager&${LAST_DAY}&limit=100`,
      ),
    );

    await userEvent.click(screen.getByRole("button", { name: "Remove source filter" }));

    expect(screen.queryByText("source: alertmanager")).not.toBeInTheDocument();
    expect(address()).toBe("/history");
  });

  test("History opens on the last 24 hours and lists what was handled in them; removing the range lists all time", async () => {
    const { calls } = stubApi({ ...historyRoutes(LAST_DAY), ...historyRoutes("") });
    renderApp("/history");

    expect(await screen.findByRole("link", { name: "KubePodCrashLooping" })).toBeInTheDocument();
    expect(screen.getByText("last 24h")).toBeInTheDocument();
    expect(address()).toBe("/history");
    expect(calls.map((call) => call.path)).toContain(`/actions/api/items?${LAST_DAY}&limit=100`);

    await userEvent.click(screen.getByRole("button", { name: "Remove range filter" }));

    expect(screen.queryByText("last 24h")).not.toBeInTheDocument();
    expect(address()).toBe("/history?range=all");
    await waitFor(() =>
      expect(calls.map((call) => call.path)).toContain("/actions/api/items?limit=100"),
    );
  });

  test("Load more continues the last 24 hours from the start the server resolved", async () => {
    const start = NOW - 24 * HOUR;
    const older = item({
      id: "item-older",
      title: "Older handled alert",
      createdDate: "2026-11-24",
    });
    const { calls } = stubApi(
      signedIn({
        "GET /actions/api/items/sources": { ok: true, sources: [] },
        [`GET /actions/api/items/stats?${LAST_DAY}`]: stats,
        [`GET /actions/api/items?${LAST_DAY}&limit=100`]: {
          ok: true,
          count: 1,
          items: [fixed],
          nextCursor: "page-2",
          from: start,
          days: [{ date: "2026-11-25", count: 1 }],
        },
        [`GET /actions/api/items?from=${start}&cursor=page-2&limit=100`]: {
          ok: true,
          count: 1,
          items: [older],
          from: start,
          days: [{ date: "2026-11-24", count: 1 }],
        },
      }),
    );
    renderApp("/history");

    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByRole("link", { name: "Older handled alert" })).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toContain(
      `/actions/api/items?from=${start}&cursor=page-2&limit=100`,
    );
  });

  test("an address with filters restores their chips and lists what they match", async () => {
    const query = "source=alertmanager&outcome=fixed&from=2026-11-16";
    const from = new Date("2026-11-16T00:00:00").getTime();
    const serverQuery = `source=alertmanager&outcome=fixed&from=${from}`;
    const { calls } = stubApi(historyRoutes(serverQuery));

    renderApp(`/history?${query}`);

    expect(await screen.findByText("source: alertmanager")).toBeInTheDocument();
    expect(screen.getByText("outcome: fixed")).toBeInTheDocument();
    expect(screen.getByText("from 16 Nov")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "KubePodCrashLooping" })).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toContain(`/actions/api/items?${serverQuery}&limit=100`);
  });
});

test("Sign out posts the logout and returns to the login page", async () => {
  // The server forgets the session once it answers the logout.
  let signedOutYet = false;
  const { calls } = stubApi({
    ...signedIn({
      "GET /actions/api/auth/providers": {
        apple: true,
        appleWeb: false,
        oidc: { name: "Pocket ID" },
      },
    }),
    get [SESSION]() {
      return signedOutYet ? signedOut[SESSION] : { ok: true, preferences };
    },
    get "POST /actions/api/auth/logout"() {
      signedOutYet = true;
      return { ok: true };
    },
  });
  renderApp("/settings");

  await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));

  expect(await screen.findByRole("link", { name: "Sign in with Pocket ID" })).toBeInTheDocument();
  expect(calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
    "/actions/api/auth/logout",
  ]);
});

test("a refused setting shows at once, then rolls back and says why", async () => {
  stubApi(
    signedIn({
      "PUT /actions/api/me/notification-preferences": {
        status: 400,
        body: { ok: false, error: "Preferences are read-only" },
      },
    }),
  );
  renderApp("/settings");
  const roundup = await screen.findByRole("switch", { name: "Daily roundup" });

  await userEvent.click(roundup);

  expect(await screen.findByText("Preferences are read-only")).toBeInTheDocument();
  expect(roundup).toHaveAttribute("aria-checked", String(preferences.dailyRoundupEnabled));
});

test("a setting whose write may have landed keeps what the server holds", async () => {
  // The server commits the write, then the reply is lost to a gateway error.
  let committed = false;
  stubApi({
    ...signedIn(),
    get [SESSION]() {
      return {
        ok: true,
        preferences: { ...preferences, dailyRoundupEnabled: !committed },
      };
    },
    get "PUT /actions/api/me/notification-preferences"() {
      committed = true;
      return { status: 502, body: { ok: false, error: "Bad gateway" } };
    },
  });
  renderApp("/settings");
  const roundup = await screen.findByRole("switch", { name: "Daily roundup" });

  await userEvent.click(roundup);

  await waitFor(() => expect(roundup).toHaveAttribute("aria-checked", "false"));
  expect(await screen.findByText("Bad gateway")).toBeInTheDocument();
});

test("two refused settings in flight together both return to the server's value", async () => {
  const refusals: ((reply: unknown) => void)[] = [];
  const { calls } = stubApi({
    ...signedIn(),
    get "PUT /actions/api/me/notification-preferences"() {
      return new Promise((resolve) => refusals.push(resolve));
    },
  });
  renderApp("/settings");
  const roundup = await screen.findByRole("switch", { name: "Daily roundup" });
  const faceId = screen.getByRole("switch", { name: "Require Face ID for approvals" });

  await userEvent.click(roundup);
  await userEvent.click(faceId);
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2));
  const reads = sessionReads(calls);
  for (const refuse of refusals) refuse({ status: 400, body: { ok: false, error: "Refused" } });

  await waitFor(() => expect(sessionReads(calls)).toBeGreaterThan(reads));
  await waitFor(() =>
    expect([roundup, faceId].map((control) => control.getAttribute("aria-checked"))).toEqual([
      String(preferences.dailyRoundupEnabled),
      String(preferences.requireAuthForApprovals),
    ]),
  );
});

test("two saved settings whose replies arrive out of order show what the server stored", async () => {
  // The server stores each write as it arrives; the replies come back newest first.
  const replies: (() => void)[] = [];
  let writes = 0;
  const stored = () => ({
    ...preferences,
    dailyRoundupEnabled: writes < 1,
    requireAuthForApprovals: writes < 2,
  });
  const { calls } = stubApi({
    ...signedIn(),
    get [SESSION]() {
      return { ok: true, preferences: stored() };
    },
    get "PUT /actions/api/me/notification-preferences"() {
      writes += 1;
      const atWrite = stored();
      return new Promise((resolve) => {
        replies.push(() => resolve({ ok: true, preferences: atWrite }));
      });
    },
  });
  renderApp("/settings");
  const roundup = await screen.findByRole("switch", { name: "Daily roundup" });
  const faceId = screen.getByRole("switch", { name: "Require Face ID for approvals" });

  await userEvent.click(roundup);
  await userEvent.click(faceId);
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2));
  const reads = sessionReads(calls);
  for (const reply of [...replies].reverse()) reply();

  // The end state is what the page shows once it has reread the server.
  await waitFor(() => expect(sessionReads(calls)).toBeGreaterThan(reads));
  await waitFor(() =>
    expect([roundup, faceId].map((control) => control.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
    ]),
  );
});

test("urgency overrides list in the server's order", async () => {
  stubApi(
    signedIn({
      [SESSION]: {
        ok: true,
        preferences: { ...preferences, urgencyOverrides: { "2": "now", "10": "whenever" } },
        urgencyOverrideOrder: ["10", "2"],
      },
    }),
  );

  renderApp("/settings");

  const table = (await screen.findByRole("columnheader", { name: "Urgency" })).closest("table")!;
  await waitFor(() =>
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.firstChild?.textContent),
    ).toEqual(["10", "2"]),
  );
});

test("Cluster stacks and lists volume sources in the server's order", async () => {
  stubApi(
    signedIn({
      "GET /actions/api/items/stats": { ...stats, volumeSources: ["hermes", "alertmanager"] },
    }),
  );

  renderApp("/cluster");

  await waitFor(() => {
    const volume = screen.getByRole("heading", { name: /Volume/ }).closest("section")!;
    expect(
      within(volume)
        .getAllByText(/^(hermes|alertmanager)$/)
        .map((legend) => legend.textContent),
    ).toEqual(["hermes", "alertmanager"]);
  });
});

describe("item detail", () => {
  const hermesUpdate = {
    id: "event-1",
    itemId: "item-9",
    at: NOW - 5 * 60_000,
    type: "hermes_update" as const,
    actor: "hermes",
    payload: { text: "Raised the memory limit to 1Gi." },
    evidence: [
      {
        step: "Read the last termination state",
        command: "kubectl -n media describe pod transcoder-7d9f",
        output: "Reason: OOMKilled",
      },
      { step: "Raise the limit in GitOps and wait for rollout" },
    ],
  };

  function renderDetail(graphRoutes: Record<string, unknown> = {}) {
    const api = stubApi(
      signedIn({
        "GET /actions/api/items/item-9": {
          ok: true,
          item: fixed,
          events: [hermesUpdate],
          fixes: [],
          priorOccurrences: [priorOccurrence],
        },
        ...graphRoutes,
      }),
    );
    renderApp("/items/item-9");
    return api;
  }

  // The iOS app's words for each standing (`ItemStanding.title`).
  test.each([
    ["fixed", "Fixed"],
    ["self-resolved", "Resolved on its own"],
    ["escalated", "Escalated to you"],
    ["noise", "Marked as noise"],
    ["queued", "Waiting for Hermes"],
    ["investigating", "Hermes is investigating"],
    ["investigation-failed", "Investigation failed"],
    ["needs-owner", "Needs you"],
    ["open", "Open"],
    ["acked", "Acknowledged"],
    ["snoozed", "Snoozed"],
    ["resolved", "Resolved"],
    ["expired", "Expired"],
  ] as const)(
    "is headed by the server's standing %s, whatever the state",
    async (standing, words) => {
      stubApi(
        signedIn({
          "GET /actions/api/items/item-9": {
            ok: true,
            item: { ...fixed, standing, state: "snoozed", outcome: "other" },
            events: [],
          },
        }),
      );
      renderApp("/items/item-9");

      await waitFor(() => expect(sectionLabels()[0]).toBe(words));
    },
  );

  test("the metric graph draws the alert's threshold and firing interval", async () => {
    renderDetail({ "GET /actions/api/items/item-9/graph?range=6h": graph });

    const chart = await screen.findByRole("img", { name: /^container_memory_working_set_bytes/ });
    const firing = `firing ${formatClock(graph.firing.startsAt)}–${formatClock(graph.firing.endsAt)}`;
    expect(chart).toHaveAccessibleName(
      `container_memory_working_set_bytes over 6h, > 537M, ${firing}`,
    );
    expect([...chart.querySelectorAll("text")].map((text) => text.textContent)).toEqual([
      "> 537M",
      formatWhen(graph.from, graph.to),
      firing,
      formatClock(graph.to),
    ]);
    expect([...chart.querySelectorAll("polyline, line, rect")].map((mark) => mark.tagName)).toEqual(
      ["rect", "line", "polyline"],
    );
  });

  test("choosing a range asks the server for that range's graph", async () => {
    const { calls } = renderDetail({
      "GET /actions/api/items/item-9/graph?range=6h": graph,
      "GET /actions/api/items/item-9/graph?range=24h": { ...graph, range: "24h" },
    });

    await userEvent.click(await screen.findByRole("radio", { name: "24h" }));

    expect(await screen.findByRole("img", { name: /over 24h/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "24h" })).toBeChecked();
    expect(calls.map((call) => call.path)).toContain("/actions/api/items/item-9/graph?range=24h");
  });

  test("the metric graph is hidden when the server has none", async () => {
    renderDetail({
      "GET /actions/api/items/item-9/graph?range=6h": {
        ok: true,
        available: false,
        range: "6h",
        reason: "The alert has no generator URL",
      },
    });

    await screen.findByRole("heading", { name: "Past occurrences" });
    expect(sectionLabels()).toEqual(["Fixed", "Timeline", "Past occurrences"]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  test("Hermes's evidence is a collapsed disclosure of numbered steps, each command with its output", async () => {
    renderDetail();

    const disclosure = (await screen.findByText("Evidence · 2 steps")).closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    await userEvent.click(within(disclosure).getByText("Evidence · 2 steps"));

    expect(disclosure).toHaveAttribute("open");
    expect(within(disclosure).getByText("1 · Read the last termination state")).toBeVisible();
    expect(
      within(disclosure).getByText("2 · Raise the limit in GitOps and wait for rollout"),
    ).toBeVisible();
    expect(disclosure.querySelectorAll("pre")).toHaveLength(1);
    expect(disclosure.querySelector("pre")?.textContent).toBe(
      "$ kubectl -n media describe pod transcoder-7d9f\nReason: OOMKilled",
    );
  });

  test("each past occurrence shows its date, outcome, root cause and fix commit", async () => {
    renderDetail();

    const section = (await screen.findByRole("heading", { name: "Past occurrences" })).closest(
      "section",
    )!;
    expect(
      within(section)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["12 Nov", "Fixed", "OOMKilled at 256Mi", "7be01d4"]);
  });
});

test("an alert's old address opens its item", async () => {
  stubApi(
    signedIn({
      "GET /actions/api/items?alertId=alert-1&limit=1": { ok: true, count: 1, items: [fixed] },
      "GET /actions/api/items/item-9": { ok: true, item: fixed, events: [] },
    }),
  );

  renderApp("/alerts/alert-1");

  await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/items/item-9"));
  expect(
    await screen.findByRole("heading", { level: 1, name: "KubePodCrashLooping" }),
  ).toBeInTheDocument();
});

describe("Hermes", () => {
  test("the top bar links Hermes between History and Settings, with its dot in the server's level", async () => {
    stubApi(signedIn({ "GET /actions/api/items/inbox": inbox() }));

    renderApp("/activity");

    const nav = await screen.findByRole("navigation");
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Inbox", "Cluster", "History", "Hermes", "Settings"]);
    const chip = screen.getAllByText("Hermes").find((label) => !label.closest("a"))!.parentElement!;
    await waitFor(() => expect(chip.querySelector("i")).toHaveClass("bg-warn"));
  });

  test("Activity's Hermes block shows the heartbeat with the model, then the failing cron count", async () => {
    stubApi(signedIn({ "GET /actions/api/items/inbox": inbox() }));

    renderApp("/activity");

    expect(await screen.findByText("Heartbeat 38s ago")).toBeInTheDocument();
    expect(screen.getAllByText("opus-5.5 · anthropic")).toHaveLength(1);
    expect(screen.getByText("1 failing ·")).toBeInTheDocument();
    expect(screen.getByText("2 jobs")).toBeInTheDocument();
  });

  test("/hermes lists cron jobs in the server's order and links each incident to its item", async () => {
    stubApi(signedIn());

    renderApp("/hermes");

    const incident = await screen.findByRole("link", { name: "Nightly backup verify failed" });
    expect(incident).toHaveAttribute("href", "/items/item-7");
    const jobs = within(screen.getAllByRole("table")[0]).getAllByRole("row").slice(1);
    expect(jobs.map((row) => row.firstChild?.textContent)).toEqual([
      "backup-verify",
      "roundup-digest",
    ]);
  });

  test("/hermes words each recent answer: approved, the chosen option, denied", async () => {
    stubApi(signedIn());

    renderApp("/hermes");

    const table = (await screen.findByRole("link", { name: "Restart ingress in edge?" })).closest(
      "table",
    )!;
    const answers = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.children[1].textContent);
    expect(answers).toEqual(["approved", "Wait", "denied"]);
  });

  test("/hermes lists each runbook script with a Run button, red and noted when it asks to confirm, waiting while it runs", async () => {
    stubApi(signedIn());

    renderApp("/hermes");

    const restart = await screen.findByRole("button", { name: "Run Restart Hermes gateway" });
    expect(restart.closest("div.border-b")).toHaveTextContent(
      "Restart Hermes gatewayAsks to confirm",
    );
    expect(restart).toHaveClass("text-accent");
    const runner = screen.getByRole("button", { name: "Run Restart script runner" });
    expect(runner.closest("div.border-b")).not.toHaveTextContent("Asks to confirm");
    expect(runner).not.toHaveClass("text-accent");
    expect(screen.getByRole("button", { name: "Run Disk usage" })).toBeDisabled();
  });

  test("/hermes shows a script's prompt before it runs, then follows the new run's output", async () => {
    const started = {
      ...recentRuns[0],
      id: "run-4",
      scriptId: "gateway-restart",
      scriptName: "Restart Hermes gateway",
      status: "queued" as const,
      startedAt: undefined,
    };
    const { calls } = stubApi(
      signedIn({
        "POST /actions/api/me/runbook/runs": { ok: true, run: started },
        "GET /actions/api/me/runbook/runs/run-4": {
          ok: true,
          run: { ...started, status: "running", startedAt: NOW },
          output: "Stopping gateway…\n",
        },
      }),
    );
    renderApp("/hermes");

    await userEvent.click(
      await screen.findByRole("button", { name: "Run Restart Hermes gateway" }),
    );
    const prompt = screen.getByRole("dialog", { name: "Run Restart Hermes gateway" });
    expect(prompt).toHaveTextContent("Restart the Hermes gateway?");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    await userEvent.click(within(prompt).getByRole("button", { name: "Run" }));

    expect(await screen.findByText("Stopping gateway…")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /^Run · Restart Hermes gateway/ }),
    ).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([
      { requestId: expect.any(String), scriptId: "gateway-restart", confirmed: true },
    ]);
  });

  test("/hermes shows the newest run's output and ends each recent run in its exit code and time", async () => {
    stubApi(signedIn());

    renderApp("/hermes");

    const output = await screen.findByLabelText("Run output");
    await waitFor(() => expect(output).toHaveTextContent("/dev/nvme0n1p2 916G 604G 266G 70% /"));
    const rows = ["Disk usage", "Restart script runner", "Tail gateway log"].map(
      (name) => screen.getByRole("button", { name }).closest("div.border-b")!.textContent,
    );
    expect(rows).toEqual([
      `Disk usagerunning · 0:07·${formatClock(recentRuns[0].createdAt)}`,
      `Restart script runnerexit 0·${formatClock(recentRuns[1].createdAt)}`,
      `Tail gateway logexit 1·${formatClock(recentRuns[2].createdAt)}`,
    ]);
  });

  test("/hermes sends a run whose reply was lost again under the same request, so it queues once", async () => {
    let attempts = 0;
    const { calls } = stubApi({
      ...signedIn(),
      get "POST /actions/api/me/runbook/runs"() {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new TypeError("Failed to fetch"))
          : { ok: true, run: { ...recentRuns[1], id: "run-4" } };
      },
    });
    renderApp("/hermes");

    const run = await screen.findByRole("button", { name: "Run Restart script runner" });
    await userEvent.click(run);
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);

    await waitFor(() => expect(attempts).toBe(2));
    const [first, again] = calls
      .filter((call) => call.method === "POST")
      .map((call) => (call.body as { requestId: string }).requestId);
    expect(first).toEqual(expect.any(String));
    expect(again).toBe(first);
  });

  test("/hermes leaves a script that needs Face ID to the iOS app", async () => {
    const [services, ...rest] = hermesStatus.status!.runbook!;
    const guarded = {
      ...services,
      scripts: [{ ...services.scripts[0], needsAuth: true }, ...services.scripts.slice(1)],
    };
    stubApi(
      signedIn({
        "GET /actions/api/hermes/status": {
          ...hermesStatus,
          status: { ...hermesStatus.status!, runbook: [guarded, ...rest] },
        },
      }),
    );

    renderApp("/hermes");

    expect(
      await screen.findByRole("button", {
        name: "Run Restart Hermes gateway in the iOS app, with Face ID",
      }),
    ).toBeDisabled();
  });

  test("/hermes says when Hermes has never sent a heartbeat", async () => {
    stubApi(signedIn({ "GET /actions/api/hermes/status": { ...hermesStatus, status: null } }));

    renderApp("/hermes");

    expect(await screen.findByText("Hermes has not sent a heartbeat yet.")).toBeInTheDocument();
  });
});

describe("incidents", () => {
  const INCIDENT = "GET /actions/api/incidents/incident-1";

  test("an incident in the inbox is one row with its member count, worst urgency and duration, and opens it", async () => {
    stubApi(
      signedIn({
        "GET /actions/api/items/inbox": inbox({
          needsYou: [item({ incident: incidentSummary() })],
        }),
        [INCIDENT]: incidentDetail(),
      }),
    );
    renderApp("/activity");

    const row = await screen.findByRole("link", { name: /Storage outage/ });
    expect(row).toHaveTextContent("Incident · 11 items · now · 47m");
    expect(screen.queryByText("KubePodCrashLooping")).not.toBeInTheDocument();
    await userEvent.click(row);
    expect(screen.getByTestId("address")).toHaveTextContent("/incidents/incident-1");
  });

  test("an item in an incident links to it from its standing", async () => {
    stubApi(
      signedIn({
        "GET /actions/api/items/item-9": {
          ok: true,
          item: item({ id: "item-9", incident: incidentSummary() }),
          events: [],
        },
      }),
    );
    renderApp("/items/item-9");

    const chip = await screen.findByRole("link", { name: "Storage outage" });
    expect(chip).toHaveAttribute("href", "/incidents/incident-1");
  });

  test("incident detail shows the header, the merged timeline, the postmortem and the members", async () => {
    stubApi(signedIn({ [INCIDENT]: incidentDetail() }));
    renderApp("/incidents/incident-1");

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Storage outage");
    expect(sectionLabels()).toEqual(["Timeline", "Postmortem", "Members"]);
    expect(screen.getByText("Added to incident · CephHealthErr")).toBeInTheDocument();
    expect(screen.getByText("Same Alertmanager group")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Summary" })).toBeInTheDocument();
    expect(screen.getByText("47 minutes").tagName).toBe("STRONG");
    expect(screen.getByText("Replace the drive cable").tagName).toBe("LI");
    expect(screen.getAllByRole("button", { name: "Remove from incident" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Add an item" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Request postmortem again" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  });

  test("an open incident offers Resolve and waits for its postmortem", async () => {
    stubApi(
      signedIn({
        [INCIDENT]: incidentDetail({
          state: "open",
          resolvedAt: undefined,
          postmortemState: "none",
          postmortem: undefined,
          postmortemAt: undefined,
          availableActions: ["resolve"],
        }),
      }),
    );
    renderApp("/incidents/incident-1");

    expect(await screen.findByRole("button", { name: "Resolve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request postmortem again" })).toBeDisabled();
    expect(
      screen.getByText("Hermes writes the postmortem once the incident resolves."),
    ).toBeInTheDocument();
  });

  test("Remove from incident takes the member out before the server answers", async () => {
    const { calls } = stubApi(
      signedIn({
        [INCIDENT]: incidentDetail(),
        "DELETE /actions/api/me/incidents/incident-1/items/item-2": new Promise(() => {}),
      }),
    );
    renderApp("/incidents/incident-1");

    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    await userEvent.click(first);

    expect(screen.queryByRole("link", { name: "CephHealthErr" })).not.toBeInTheDocument();
    // The removal shows its result, so Add an item stays usable.
    expect(screen.getByRole("button", { name: "Add an item" })).toBeEnabled();
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual([
      "/actions/api/me/incidents/incident-1/items/item-2",
    ]);
  });

  test("a reread while a removal is on its way keeps the member gone", async () => {
    stubApi(
      signedIn({
        [INCIDENT]: incidentDetail(),
        "DELETE /actions/api/me/incidents/incident-1/items/item-2": new Promise(() => {}),
      }),
    );
    const { queryClient } = renderApp("/incidents/incident-1");

    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    await userEvent.click(first);
    await queryClient.refetchQueries({ queryKey: ["incident", "incident-1"], exact: true });

    const shown = queryClient.getQueryData<IncidentGetResponse>(["incident", "incident-1"])!;
    expect(shown.members.map((member) => member.id)).toEqual(["item-1"]);
  });

  test("a removal whose reply is lost stays shown until a read says what the server kept", async () => {
    const routes: Record<string, unknown> = signedIn({
      [INCIDENT]: incidentDetail(),
      "DELETE /actions/api/me/incidents/incident-1/items/item-2": {
        status: 502,
        body: { ok: false, error: "Bad gateway" },
      },
    });
    stubApi(routes);
    const { queryClient } = renderApp("/incidents/incident-1");
    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    routes[INCIDENT] = { status: 503, body: { ok: false, error: "Unavailable" } };

    await userEvent.click(first);
    await screen.findByText("Bad gateway");
    expect(screen.queryByRole("link", { name: "CephHealthErr" })).not.toBeInTheDocument();

    routes[INCIDENT] = incidentDetail();
    await queryClient.refetchQueries({ queryKey: ["incident", "incident-1"], exact: true });
    expect(await screen.findByRole("link", { name: "CephHealthErr" })).toBeInTheDocument();
  });

  test("a later refusal keeps a removal whose reply was lost until a read settles it", async () => {
    const routes: Record<string, unknown> = signedIn({
      [INCIDENT]: incidentDetail(),
      "DELETE /actions/api/me/incidents/incident-1/items/item-2": {
        status: 502,
        body: { ok: false, error: "Bad gateway" },
      },
      "POST /actions/api/me/incidents/incident-1/postmortem": {
        status: 409,
        body: { ok: false, error: "A postmortem is already on its way" },
      },
    });
    stubApi(routes);
    renderApp("/incidents/incident-1");
    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    routes[INCIDENT] = { status: 503, body: { ok: false, error: "Unavailable" } };
    await userEvent.click(first);
    await screen.findByText("Bad gateway");

    await userEvent.click(screen.getByRole("button", { name: "Request postmortem again" }));
    await screen.findByText("A postmortem is already on its way");

    // No read has said whether the removal landed, so it stays shown.
    expect(screen.queryByRole("link", { name: "CephHealthErr" })).not.toBeInTheDocument();
  });

  test("a reread from before a removal settled neither shows nor restores the member", async () => {
    let answerRemoval!: (reply: unknown) => void;
    let answerRead!: (reply: unknown) => void;
    const routes: Record<string, unknown> = signedIn({
      "DELETE /actions/api/me/incidents/incident-1/items/item-2": new Promise((resolve) => {
        answerRemoval = resolve;
      }),
      "POST /actions/api/me/incidents/incident-1/postmortem": {
        status: 409,
        body: { ok: false, error: "A postmortem is already on its way" },
      },
    });
    // The page's first read, then a reread held until the removal settled, then reads that fail.
    const reads: unknown[] = [
      incidentDetail(),
      new Promise((resolve) => {
        answerRead = resolve;
      }),
    ];
    Object.defineProperty(routes, INCIDENT, {
      get: () => reads.shift() ?? { status: 503, body: { ok: false, error: "Unavailable" } },
    });
    stubApi(routes);
    const { queryClient } = renderApp("/incidents/incident-1");
    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    await userEvent.click(first);
    const reread = queryClient.refetchQueries({
      queryKey: ["incident", "incident-1"],
      exact: true,
    });
    await waitFor(() => expect(reads).toHaveLength(0));
    const removed = incidentDetail();
    removed.members = removed.members.filter((member) => member.id !== "item-2");
    answerRemoval(removed);
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    answerRead(incidentDetail());
    await reread;
    const shown = queryClient.getQueryData<IncidentGetResponse>(["incident", "incident-1"])!;
    expect(shown.members.map((member) => member.id)).toEqual(["item-1"]);

    await userEvent.click(screen.getByRole("button", { name: "Request postmortem again" }));
    await screen.findByText("A postmortem is already on its way");

    expect(screen.queryByRole("link", { name: "CephHealthErr" })).not.toBeInTheDocument();
  });

  test("a refused removal puts the member back and says why", async () => {
    stubApi(
      signedIn({
        [INCIDENT]: incidentDetail(),
        "DELETE /actions/api/me/incidents/incident-1/items/item-2": {
          status: 404,
          body: { ok: false, error: "Item is not in this incident" },
        },
      }),
    );
    renderApp("/incidents/incident-1");

    const [first] = await screen.findAllByRole("button", { name: "Remove from incident" });
    await userEvent.click(first);

    expect(await screen.findByText("Item is not in this incident")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "CephHealthErr" })).toBeInTheDocument();
  });

  test("Add an item lists the server's candidates and adds the chosen one", async () => {
    const { calls } = stubApi(
      signedIn({
        [INCIDENT]: incidentDetail(),
        "GET /actions/api/incidents/incident-1/candidates": {
          ok: true,
          items: [item({ id: "item-7", title: "Nightly backup verify failed" })],
        },
        "POST /actions/api/me/incidents/incident-1/items": incidentDetail(),
      }),
    );
    renderApp("/incidents/incident-1");

    await userEvent.click(await screen.findByRole("button", { name: "Add an item" }));
    await userEvent.click(
      await screen.findByRole("button", { name: /Nightly backup verify failed/ }),
    );

    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          path: "/actions/api/me/incidents/incident-1/items",
          body: { itemId: "item-7" },
        },
      ]),
    );
    expect(screen.queryByRole("dialog", { name: "Add an item" })).not.toBeInTheDocument();
  });

  test("History shows an incident as one row that opens it", async () => {
    stubApi(
      signedIn({
        [`GET /actions/api/items?${LAST_DAY}&limit=100`]: {
          ok: true,
          count: 1,
          items: [
            item({
              state: "resolved",
              createdDate: "2026-11-22",
              incident: incidentSummary({ state: "resolved", resolvedAt: NOW }),
            }),
          ],
          days: [{ date: "2026-11-22", count: 1 }],
        },
      }),
    );
    renderApp("/history");

    const link = await screen.findByRole("link", { name: "Storage outage" });
    expect(link).toHaveAttribute("href", "/incidents/incident-1");
    expect(link.closest("tr")).toHaveTextContent("Incident · 11 items · now · 47m");
  });
});
