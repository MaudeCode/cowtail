import { internalMutation, internalQuery } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { patchAlert } from "./alerts";
import { patchInvestigationJob, recordAlertDispatch, recordAlertHermesUpdate } from "./items";

const EVIDENCE_OUTPUT_LIMIT_BYTES = 4096;
const EVIDENCE_TRUNCATED_MARKER = "\n… [output truncated]";

// Keeps the first 4 KB of a step's output and marks the cut.
function truncateOutput(output: string) {
  const bytes = new TextEncoder().encode(output);
  if (bytes.length <= EVIDENCE_OUTPUT_LIMIT_BYTES) return output;
  // A cut through a multi-byte character decodes to U+FFFD; drop it.
  const kept = new TextDecoder().decode(bytes.slice(0, EVIDENCE_OUTPUT_LIMIT_BYTES));
  return kept.replace(/\uFFFD$/, "") + EVIDENCE_TRUNCATED_MARKER;
}

const evidenceStepValidator = v.object({
  step: v.string(),
  command: v.optional(v.string()),
  output: v.optional(v.string()),
  at: v.optional(v.number()),
});

async function investigationMemberIds(ctx: MutationCtx, job: Doc<"investigationJobs">) {
  const sourceEvent = await ctx.db.get(job.sourceEventId);
  return sourceEvent?.investigationAlertIds ?? [job.alertId];
}

async function resolvedMembers(ctx: MutationCtx, memberIds: Id<"alerts">[]) {
  // Read the immutable membership and current statuses in the completion transaction.
  // Outcomes and owner dispositions never substitute for lifecycle resolution.
  const alerts = await Promise.all(
    memberIds.map(async (id) => {
      const alert = await ctx.db.get(id);
      if (!alert) throw new Error("alert not found");
      return alert;
    }),
  );
  const unresolvedAlertIds = alerts
    .filter((alert) => alert.status !== "resolved")
    .map((alert) => alert._id);
  if (unresolvedAlertIds.length > 0) {
    throw new ConvexError({
      code: "INVESTIGATION_MEMBERS_UNRESOLVED",
      unresolvedAlertIds,
    });
  }
  return alerts;
}

const jobStatusValidator = v.union(
  v.literal("queued"),
  v.literal("claimed"),
  v.literal("done"),
  v.literal("failed"),
  v.literal("deadletter"),
);

const priorityValidator = v.union(v.literal("low"), v.literal("normal"), v.literal("high"));

const errorEntryValidator = v.object({
  at: v.number(),
  phase: v.string(),
  error: v.string(),
  retryable: v.boolean(),
});

export const createOrCoalesceForAlert = internalMutation({
  args: {
    alertId: v.id("alerts"),
    sourceEventId: v.id("alertmanagerEvents"),
    fingerprint: v.string(),
    dedupeKey: v.string(),
    alertStatus: v.string(),
    severity: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    if (args.alertStatus !== "firing") {
      return null;
    }

    const jobs = await ctx.db
      .query("investigationJobs")
      .withIndex("by_alertId", (q) => q.eq("alertId", args.alertId))
      .collect();
    const queued = jobs.find((job) => job.status === "queued");
    if (queued) {
      await ctx.db.patch(queued._id, {
        sourceEventId: args.sourceEventId,
        updatedAt: args.now,
      });
      return queued._id;
    }

    const jobId = await ctx.db.insert("investigationJobs", {
      alertId: args.alertId,
      sourceEventId: args.sourceEventId,
      fingerprint: args.fingerprint,
      dedupeKey: args.dedupeKey,
      status: "queued",
      priority: args.severity === "critical" ? "high" : "normal",
      attempts: 0,
      maxAttempts: 5,
      nextAttemptAt: args.now,
      errorHistory: [],
      createdAt: args.now,
      updatedAt: args.now,
    });
    await recordAlertDispatch(ctx, args.alertId, jobId, args.now);
    return jobId;
  },
});

export const claim = internalMutation({
  args: {
    jobId: v.optional(v.id("investigationJobs")),
    workerId: v.string(),
    claimToken: v.string(),
    leaseSeconds: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const job = args.jobId
      ? await ctx.db.get(args.jobId)
      : await ctx.db
          .query("investigationJobs")
          .withIndex("by_status_nextAttemptAt", (q) =>
            q.eq("status", "queued").lte("nextAttemptAt", args.now),
          )
          .first();

    if (!job || job.status !== "queued" || job.nextAttemptAt > args.now) {
      return null;
    }

    await patchInvestigationJob(ctx, job._id, {
      status: "claimed",
      claimedBy: args.workerId,
      claimToken: args.claimToken,
      claimedAt: args.now,
      leaseUntil: args.now + args.leaseSeconds * 1000,
      attempts: job.attempts + 1,
      updatedAt: args.now,
    });

    return await ctx.db.get(job._id);
  },
});

export const renew = internalMutation({
  args: {
    id: v.id("investigationJobs"),
    claimToken: v.string(),
    leaseSeconds: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job || job.status !== "claimed" || job.claimToken !== args.claimToken) {
      throw new Error("job is not claimed by this token");
    }
    const leaseUntil = args.now + args.leaseSeconds * 1000;
    await ctx.db.patch(args.id, { leaseUntil, updatedAt: args.now });
    return { leaseUntil };
  },
});

export const complete = internalMutation({
  args: {
    id: v.id("investigationJobs"),
    claimToken: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job || job.status !== "claimed" || job.claimToken !== args.claimToken) {
      throw new Error("job is not claimed by this token");
    }
    await resolvedMembers(ctx, await investigationMemberIds(ctx, job));
    await patchInvestigationJob(ctx, args.id, {
      status: "done",
      completedAt: args.now,
      claimedBy: undefined,
      claimToken: undefined,
      claimedAt: undefined,
      leaseUntil: undefined,
      updatedAt: args.now,
    });
    return { ok: true };
  },
});

export const completeBatch = internalMutation({
  args: {
    id: v.id("investigationJobs"),
    claimToken: v.string(),
    results: v.array(
      v.object({
        alertId: v.id("alerts"),
        outcome: v.string(),
        summary: v.string(),
        action: v.string(),
        rootCause: v.optional(v.string()),
        messaged: v.boolean(),
        // At most 20 steps; the HTTP route refuses more.
        evidence: v.optional(v.array(evidenceStepValidator)),
      }),
    ),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job || job.status !== "claimed" || job.claimToken !== args.claimToken) {
      throw new Error("job is not claimed by this token");
    }

    const memberIds = await investigationMemberIds(ctx, job);
    const expected = new Set(memberIds.map(String));
    const received = new Set(args.results.map((result) => String(result.alertId)));
    if (args.results.some((result) => result.outcome === "pending")) {
      throw new Error("batch results require terminal outcomes; pending is not terminal");
    }
    if (
      received.size !== args.results.length ||
      received.size !== expected.size ||
      [...expected].some((alertId) => !received.has(alertId))
    ) {
      throw new Error(
        "batch results must cover every firing alert in the source event exactly once",
      );
    }

    // Validate every member before the first write, including owner-disposition alerts.
    const alerts = await resolvedMembers(ctx, memberIds);
    const byId = new Map(alerts.map((alert) => [String(alert._id), alert]));
    for (const result of args.results) {
      const alert = byId.get(String(result.alertId))!;
      if (!alert.ownerDisposition) {
        await patchAlert(
          ctx,
          result.alertId,
          {
            outcome: result.outcome,
            summary: result.summary,
            action: result.action,
            rootCause: result.rootCause,
            messaged: result.messaged,
          },
          { actor: "hermes", now: args.now },
        );
      }
      // The owner's call stands, but what Hermes found still goes on the item's timeline.
      await recordAlertHermesUpdate(ctx, result.alertId, args.now, {
        text: result.summary,
        evidence: result.evidence?.map((step) =>
          step.output === undefined ? step : { ...step, output: truncateOutput(step.output) },
        ),
      });
    }

    await patchInvestigationJob(ctx, args.id, {
      status: "done",
      completedAt: args.now,
      claimedBy: undefined,
      claimToken: undefined,
      claimedAt: undefined,
      leaseUntil: undefined,
      updatedAt: args.now,
    });
    return { ok: true, completedAlertCount: args.results.length };
  },
});

export const fail = internalMutation({
  args: {
    id: v.id("investigationJobs"),
    claimToken: v.string(),
    phase: v.string(),
    error: v.string(),
    retryable: v.boolean(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job) {
      throw new Error("job not found");
    }
    if (job.status !== "claimed" || job.claimToken !== args.claimToken) {
      throw new Error("job is not claimed by this token");
    }

    const errorHistory = [
      ...job.errorHistory,
      { at: args.now, phase: args.phase, error: args.error, retryable: args.retryable },
    ];
    const shouldRetry = args.retryable && job.attempts < job.maxAttempts;
    if (shouldRetry) {
      const delayMs = Math.min(60 * 60 * 1000, 60 * 1000 * 5 ** Math.max(job.attempts - 1, 0));
      await patchInvestigationJob(ctx, args.id, {
        status: "queued",
        nextAttemptAt: args.now + delayMs,
        claimedBy: undefined,
        claimToken: undefined,
        claimedAt: undefined,
        leaseUntil: undefined,
        lastError: args.error,
        errorHistory,
        updatedAt: args.now,
      });
      // The previous delivery acknowledged the preceding claim. Retrying that
      // request ID would only hit Hermes deduplication, so persist a fresh one
      // atomically with releasing the claim. The existing cron drains it.
      await ctx.db.insert("jobDeliveries", {
        jobId: job._id,
        target: "hermes:cowtail-alert-job",
        status: "pending",
        attempts: 0,
        jobAttempts: job.attempts,
        nextAttemptAt: args.now + delayMs,
        createdAt: args.now,
        updatedAt: args.now,
      });
      return { status: "queued" };
    }

    await patchInvestigationJob(ctx, args.id, {
      status: "deadletter",
      claimedBy: undefined,
      claimToken: undefined,
      claimedAt: undefined,
      leaseUntil: undefined,
      lastError: args.error,
      errorHistory,
      deadletteredAt: args.now,
      deadletterReason: args.error,
      updatedAt: args.now,
    });
    return { status: "deadletter" };
  },
});

export const requeue = internalMutation({
  args: {
    id: v.id("investigationJobs"),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    await patchInvestigationJob(ctx, args.id, {
      status: "queued",
      nextAttemptAt: args.now,
      attempts: 0,
      claimedBy: undefined,
      claimToken: undefined,
      claimedAt: undefined,
      leaseUntil: undefined,
      lastError: undefined,
      errorHistory: [],
      completedAt: undefined,
      deadletteredAt: undefined,
      deadletterReason: undefined,
      updatedAt: args.now,
    });
    return { ok: true };
  },
});

export const getById = internalQuery({
  args: { id: v.id("investigationJobs") },
  handler: async (ctx, args) => await ctx.db.get(args.id),
});

export const deadletters = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 50, 200));
    return await ctx.db
      .query("investigationJobs")
      .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "deadletter"))
      .take(limit);
  },
});

export const deadlettersByTimeRange = internalQuery({
  args: {
    from: v.number(),
    to: v.number(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 200, 500));
    const jobs = await ctx.db
      .query("investigationJobs")
      .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "deadletter"))
      .take(limit);
    return jobs.filter(
      (job) =>
        job.deadletteredAt !== undefined &&
        job.deadletteredAt >= args.from &&
        job.deadletteredAt <= args.to,
    );
  },
});

export { jobStatusValidator, priorityValidator, errorEntryValidator };
