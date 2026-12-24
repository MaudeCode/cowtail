import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Id } from "./_generated/dataModel";
import {
  type Backend,
  advance,
  newBackend,
  request,
  row,
  rows,
  stubEnv,
} from "../test/convexHarness";

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const MINUTE = 60_000;
const ALERTMANAGER = "https://alertmanager.test";
const ALERTS_URL = `${ALERTMANAGER}/api/v2/alerts?active=true&silenced=true&inhibited=true&unprocessed=true`;
const STARTS_AT = "2026-12-24T11:58:30.123Z";
const RECONCILED_ACTION =
  "Resolved by Alertmanager state reconciliation (resolved webhook not received).";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  stubEnv({
    COWTAIL_ALERTMANAGER_WEBHOOK_TOKEN: "alertmanager-token",
    ALERTMANAGER_BASE_URL: ALERTMANAGER,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const held = (status = {}, startsAt = STARTS_AT) => ({
  fingerprint: "fp-1",
  startsAt,
  status: { state: "active", silencedBy: [], inhibitedBy: [], ...status },
});

// Alertmanager's v2 alert list and status, refusing any other URL.
function fakeAlertmanager({
  alerts = async () => Response.json([]),
  startedAt = new Date(NOW - 60 * MINUTE).toISOString(),
}: { alerts?: () => Promise<Response>; startedAt?: string } = {}) {
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      fetched.push(String(url));
      if (url === ALERTS_URL) return await alerts();
      if (url === `${ALERTMANAGER}/api/v2/status`) return Response.json({ uptime: startedAt });
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  return fetched;
}

async function fire(t: Backend, fingerprint: string | undefined = "fp-1") {
  const response = await request(t, "/api/alerts/webhook", {
    method: "POST",
    bearer: "alertmanager-token",
    body: {
      receiver: "cowtail-investigate",
      status: "firing",
      alerts: [
        {
          status: "firing",
          fingerprint,
          startsAt: STARTS_AT,
          labels: { alertname: "NodeDown", severity: "warning", namespace: "media" },
          annotations: { description: "Node is down" },
        },
      ],
    },
  });
  expect(response.status).toBe(200);
  return (await rows(t, "alerts"))[0]!;
}

const reconcile = (t: Backend, ms: number) =>
  advance(t, ms, { only: ["resolve firing alerts Alertmanager no longer holds"] });

const claim = makeFunctionReference<"mutation">("investigationJobs:claim");
const jobArgs = (id: Id<"investigationJobs">) => ({ id, claimToken: "claim-1", now: NOW });

describe("reconciling firing alerts with Alertmanager", () => {
  test.each([
    ["complete", () => ({})],
    [
      "completeBatch",
      (alertId: Id<"alerts">) => ({
        results: [
          { alertId, outcome: "fixed", summary: "Recovered", action: "None", messaged: false },
        ],
      }),
    ],
  ] as const)(
    "an alert Alertmanager dropped resolves and lets %s close its job",
    async (name, results) => {
      const t = newBackend();
      fakeAlertmanager();
      const alert = await fire(t);
      const [job] = await rows(t, "investigationJobs");
      await t.mutation(claim, {
        jobId: job!._id,
        workerId: "worker",
        claimToken: "claim-1",
        leaseSeconds: 600,
        now: NOW,
      });

      await reconcile(t, 2 * MINUTE);

      const reconciledAt = NOW + 2 * MINUTE;
      expect(await row(t, alert._id)).toMatchObject({
        status: "resolved",
        endsAt: reconciledAt,
        resolvedAt: reconciledAt,
        outcome: "self-resolved",
        action: RECONCILED_ACTION,
      });
      expect((await rows(t, "items")).map((item) => [item.alertId, item.state])).toEqual([
        [alert._id, "resolved"],
      ]);
      await t.mutation(makeFunctionReference<"mutation">(`investigationJobs:${name}`), {
        ...jobArgs(job!._id),
        ...results(alert._id),
      });
      expect((await row(t, job!._id))?.status).toBe("done");
    },
  );

  test.each([
    ["active", {}],
    ["silenced", { state: "suppressed", silencedBy: ["silence-1"] }],
    ["inhibited", { state: "suppressed", inhibitedBy: ["fp-2"] }],
  ])("an alert Alertmanager holds as %s stays firing", async (_name, status) => {
    const t = newBackend();
    const fetched = fakeAlertmanager({ alerts: async () => Response.json([held(status)]) });
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE);

    expect(fetched).toEqual([ALERTS_URL]);
    expect((await row(t, alert._id))?.status).toBe("firing");
  });

  test("a later firing of the same alert does not keep the earlier one open", async () => {
    const t = newBackend();
    fakeAlertmanager({
      alerts: async () => Response.json([held({}, "2026-12-24T12:01:00.000Z")]),
    });
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE);

    expect((await row(t, alert._id))?.status).toBe("resolved");
  });

  test("an alert received within two minutes is left alone without asking Alertmanager", async () => {
    const t = newBackend();
    const fetched = fakeAlertmanager();
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE - 1);

    expect(fetched).toEqual([]);
    expect((await row(t, alert._id))?.status).toBe("firing");
  });

  test("nothing is asked or resolved when no Alertmanager is configured", async () => {
    vi.stubEnv("ALERTMANAGER_BASE_URL", "");
    const t = newBackend();
    const fetched = fakeAlertmanager();
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE);

    expect(fetched).toEqual([]);
    expect((await row(t, alert._id))?.status).toBe("firing");
  });

  test.each([
    ["an HTTP error", async () => new Response("[]", { status: 503 })],
    ["a timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
    ["a body that is not JSON", async () => new Response("<html>")],
    ["a body that is not a list", async () => Response.json({ alerts: [] })],
    ["an alert without a fingerprint", async () => Response.json([{ startsAt: STARTS_AT }])],
    ["an alert without a start time", async () => Response.json([{ fingerprint: "fp-2" }])],
  ])("%s from Alertmanager resolves nothing", async (_name, alerts) => {
    const t = newBackend();
    const fetched = fakeAlertmanager({ alerts });
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE);

    expect(fetched).toEqual([ALERTS_URL]);
    expect(await row(t, alert._id)).toEqual(alert);
  });

  test("a restarted Alertmanager resolves nothing until Prometheus has sent its alerts again", async () => {
    const t = newBackend();
    fakeAlertmanager({ startedAt: new Date(NOW + MINUTE).toISOString() });
    const alert = await fire(t);
    await reconcile(t, 10 * MINUTE);
    expect((await row(t, alert._id))?.status).toBe("firing");

    await reconcile(t, MINUTE);
    expect((await row(t, alert._id))?.status).toBe("resolved");
  });

  test("an Alertmanager that does not say when it started resolves nothing", async () => {
    const t = newBackend();
    fakeAlertmanager({ startedAt: "" });
    const alert = await fire(t);
    await reconcile(t, 2 * MINUTE);

    expect(await row(t, alert._id)).toEqual(alert);
  });

  test("an alert that came without a fingerprint cannot be missed, so it stays firing", async () => {
    const t = newBackend();
    fakeAlertmanager();
    const alert = await fire(t, "");
    await reconcile(t, 2 * MINUTE);

    expect((await row(t, alert._id))?.status).toBe("firing");
  });

  test.each(["fixed", "noise", "escalated"])(
    "reconciling keeps an alert's %s outcome",
    async (outcome) => {
      const t = newBackend();
      fakeAlertmanager();
      const alert = await fire(t);
      await t.run((ctx) => ctx.db.patch(alert._id, { outcome, action: "Investigated" }));
      await reconcile(t, 2 * MINUTE);

      expect(await row(t, alert._id)).toMatchObject({
        status: "resolved",
        outcome,
        action: "Investigated",
      });
    },
  );
});
