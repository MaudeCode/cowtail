import type {
  HealthResponse,
  HermesStatusResponse,
  IncidentGetResponse,
  IncidentSummary,
  ItemInboxResponse,
  ItemRecord,
  ItemStatsResponse,
  MaintenanceWindowRecord,
  NotificationPreferences,
  RunbookRunGetResponse,
  RunbookRunRecord,
} from "@maudecode/cowtail-protocol";

// Synthetic replies shaped by the protocol schemas the app parses every reply with.

const MINUTE = 60_000;
// A fixed local noon, never the real clock: a fixture minutes before real now falls on the
// previous day just after midnight, and the page then words its time as a date. The suite's
// setup holds the clock at NOW for every test.
export const NOW = new Date(2026, 10, 25, 12).getTime();

export function item(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    id: "item-1",
    source: "alertmanager",
    sourceInfo: { slug: "alertmanager", displayName: "Alertmanager" },
    kind: "alert",
    urgency: "now",
    state: "open",
    needsOwner: true,
    title: "KubePodCrashLooping",
    body: "",
    links: [],
    context: {},
    occurrenceCount: 1,
    actions: [],
    availableActions: [],
    createdAt: NOW - 30 * MINUTE,
    updatedAt: NOW - 10 * MINUTE,
    ...overrides,
  };
}

export function incidentSummary(overrides: Partial<IncidentSummary> = {}): IncidentSummary {
  return {
    id: "incident-1",
    title: "Storage outage",
    state: "open",
    memberCount: 11,
    worstUrgency: "now",
    startedAt: NOW - 47 * MINUTE,
    durationMs: 47 * MINUTE,
    ...overrides,
  };
}

// A resolved incident of two alerts with Hermes's postmortem, as /incidents/incident-1 shows it.
export function incidentDetail(
  overrides: Partial<IncidentGetResponse["incident"]> = {},
): IncidentGetResponse {
  const summary = incidentSummary({
    state: "resolved",
    memberCount: 2,
    resolvedAt: NOW - 5 * MINUTE,
    durationMs: 42 * MINUTE,
  });
  return {
    ok: true,
    incident: {
      ...summary,
      createdAt: NOW - 46 * MINUTE,
      postmortemState: "written",
      postmortem:
        "## Summary\nosd.4 dropped off the cluster for **47 minutes**.\n\n## Follow-ups\n- Replace the drive cable\n- Lower the OSD down-out interval",
      postmortemAt: NOW - 2 * MINUTE,
      availableActions: ["request_postmortem"],
      ...overrides,
    },
    members: [
      item({
        id: "item-2",
        title: "CephHealthErr",
        state: "resolved",
        outcome: "self-resolved",
        incident: summary,
      }),
      item({
        id: "item-1",
        title: "CephOSDDown",
        state: "resolved",
        outcome: "fixed",
        incident: summary,
      }),
    ],
    events: [
      {
        id: "event-1",
        itemId: "item-1",
        at: NOW - 47 * MINUTE,
        type: "created",
        actor: "alertmanager",
        payload: { state: "open" },
        itemTitle: "CephOSDDown",
      },
      {
        id: "event-2",
        itemId: "item-2",
        incidentId: "incident-1",
        at: NOW - 46 * MINUTE,
        type: "item_added",
        actor: "cowtail",
        payload: { itemTitle: "CephHealthErr", reason: "Same Alertmanager group" },
        itemTitle: "CephHealthErr",
      },
      {
        id: "event-3",
        incidentId: "incident-1",
        at: NOW - 2 * MINUTE,
        type: "postmortem_written",
        actor: "hermes",
        payload: {},
      },
    ],
  };
}

export function inbox(
  lists: Partial<Omit<ItemInboxResponse, "ok" | "counts">> = {},
): ItemInboxResponse {
  const needsYou = lists.needsYou ?? [];
  const withHermes = lists.withHermes ?? [];
  const upcoming = lists.upcoming ?? [];
  return {
    ok: true as const,
    counts: {
      needsYou: needsYou.length,
      withHermes: withHermes.length,
      upcoming: upcoming.length,
    },
    needsYou,
    withHermes,
    upcoming,
    badge: lists.badge ?? needsYou.length,
    // Needs-you items are always live; a test that reads the rest names them.
    liveItemIds: lists.liveItemIds ?? needsYou.map((item) => item.id),
  };
}

export function maintenanceWindow(
  overrides: Partial<MaintenanceWindowRecord> = {},
): MaintenanceWindowRecord {
  return {
    id: "window-1",
    title: "Cluster upgrade",
    startsAt: NOW - 18 * MINUTE,
    endsAt: NOW + 42 * MINUTE,
    createdBy: "owner",
    matchers: [],
    sources: ["alertmanager"],
    allAlerts: true,
    heldSources: [],
    active: true,
    silenceIds: ["silence-1"],
    ...overrides,
  };
}

export const MAINTENANCE = "GET /actions/api/me/maintenance-windows";

export const health: HealthResponse = {
  nodes: [{ name: "node-1", status: "Ready", cpu: 34, memory: 58 }],
  cephStatus: "HEALTH_OK",
  cephMessage: "All PGs active+clean",
  storageUsed: 14.6,
  storageTotal: 24,
  storageUnit: "TiB",
  readyNodes: 1,
  alertPipeline: { state: "ok", lastWatchdogAt: NOW - 2 * MINUTE },
};

export const stats: ItemStatsResponse = {
  ok: true,
  from: NOW - 7 * 24 * 60 * MINUTE,
  to: NOW,
  timeZone: "America/New_York",
  createdCount: 3,
  resolvedCount: 2,
  outcomeMix: { fixed: 1, "self-resolved": 0, noise: 1, escalated: 0, other: 0 },
  noiseRate: 0.5,
  timeToResolve: [{ kind: "alert", count: 2, medianMs: 14 * MINUTE, p90Ms: 130 * MINUTE }],
  repeatOffenders: [
    {
      dedupeKey: "target-down",
      title: "TargetDown",
      occurrenceCount: 3,
      noiseShare: 0.9,
      lastSeenAt: NOW - MINUTE,
    },
  ],
  dailyVolume: [{ date: "2026-11-23", total: 3, bySource: { alertmanager: 2, hermes: 1 } }],
  volumeSources: ["alertmanager", "hermes"],
  firingCount: 1,
  firingByNamespace: [
    { namespace: "media", count: 1, itemIds: ["item-1"], titles: ["KubePodCrashLooping"] },
  ],
};

// The newest run is in progress; the two before it ended.
export const runningRun: RunbookRunRecord = {
  id: "run-3",
  scriptId: "disk-usage",
  scriptName: "Disk usage",
  status: "running",
  active: true,
  createdAt: NOW - 8_000,
  startedAt: NOW - 7_000,
};

export const recentRuns: RunbookRunRecord[] = [
  runningRun,
  {
    id: "run-2",
    scriptId: "runner-restart",
    scriptName: "Restart script runner",
    status: "succeeded",
    active: false,
    exitCode: 0,
    createdAt: NOW - 30 * MINUTE,
    startedAt: NOW - 30 * MINUTE,
    finishedAt: NOW - 29 * MINUTE,
  },
  {
    id: "run-1",
    scriptId: "gateway-log",
    scriptName: "Tail gateway log",
    status: "failed",
    active: false,
    exitCode: 1,
    createdAt: NOW - 32 * MINUTE,
    startedAt: NOW - 32 * MINUTE,
    finishedAt: NOW - 32 * MINUTE,
  },
];

export const runningRunReply: RunbookRunGetResponse = {
  ok: true,
  run: runningRun,
  output: "$ df -h /var/lib\n/dev/nvme0n1p2  916G  604G  266G  70% /\n",
};

export const hermesStatus: HermesStatusResponse = {
  ok: true,
  status: {
    receivedAt: NOW - 38_000,
    heartbeatMissing: false,
    statusLevel: "amber",
    snapshot: {
      platforms: ["cowtail", "telegram"],
      model: "opus-5.5",
      provider: "anthropic",
      cronJobs: [],
      openIncidents: [],
      kanban: { blocked: 2, running: 1 },
      budget: { today: "62%" },
      rateLimits: { anthropic: "ok" },
    },
    // The server's order: failing first.
    cronJobs: [
      {
        id: "job-2",
        name: "backup-verify",
        schedule: "0 3 * * *",
        lastStatus: "error",
        failing: true,
      },
      {
        id: "job-1",
        name: "roundup-digest",
        schedule: "0 8 * * *",
        lastStatus: "ok",
        failing: false,
      },
    ],
    cronJobCount: 2,
    failingCronCount: 1,
    incidentCount: 1,
    kanbanBlocked: true,
    budgetOrder: ["today"],
    rateLimitOrder: ["anthropic"],
    runbook: [
      {
        category: "services",
        scripts: [
          {
            id: "gateway-restart",
            name: "Restart Hermes gateway",
            category: "services",
            confirm: "Restart the Hermes gateway?",
            confirmText: "Restart the Hermes gateway?",
            needsAuth: false,
            running: false,
          },
          {
            id: "runner-restart",
            name: "Restart script runner",
            category: "services",
            needsAuth: false,
            running: false,
          },
        ],
      },
      {
        category: "diagnostics",
        scripts: [
          {
            id: "disk-usage",
            name: "Disk usage",
            category: "diagnostics",
            needsAuth: false,
            running: true,
          },
        ],
      },
    ],
    incidents: [
      {
        id: "inc-1",
        jobId: "job-2",
        state: "open",
        jobName: "backup-verify",
        itemId: "item-7",
        itemTitle: "Nightly backup verify failed",
      },
    ],
  },
  recentAnswers: [
    {
      itemId: "item-3",
      title: "Restart ingress in edge?",
      answer: { type: "approve" },
      answeredAt: NOW,
    },
    {
      itemId: "item-4",
      title: "Rebalance now or wait?",
      answer: { type: "choose", option: "Wait" },
      answeredAt: NOW,
    },
    { itemId: "item-5", title: "Delete 14 stale PVCs?", answer: { type: "deny" }, answeredAt: NOW },
  ],
  recentRuns,
};

export const preferences: NotificationPreferences = {
  dailyRoundupEnabled: true,
  quietHours: null,
  urgencyOverrides: { factory: "whenever" },
  requireAuthForApprovals: true,
};

export const SESSION = "GET /actions/api/me/notification-preferences";

// The routes every signed-in page reads.
export function signedIn(routes: Record<string, unknown> = {}) {
  return {
    [SESSION]: { ok: true, preferences },
    "GET /actions/api/me/notification-preferences/services": { ok: true, services: [] },
    "GET /actions/api/me/messages": { ok: true, messages: [], historyPending: false, badge: 0 },
    "GET /actions/api/health": health,
    "GET /actions/api/hermes/status": hermesStatus,
    [MAINTENANCE]: { ok: true, active: [], recent: [], sourceChoices: [] },
    "GET /actions/api/me/runbook/runs/run-3": runningRunReply,
    ...routes,
  };
}
