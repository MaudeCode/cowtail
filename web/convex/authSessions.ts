import { v } from "convex/values";

import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type DatabaseReader,
} from "./_generated/server";
import { oidcRenewalReceipt } from "./oidcRenewal";

export const REALTIME_CONVEX_TOKEN_ENV_VAR = "COWTAIL_REALTIME_CONVEX_TOKEN";

// A session lasts this long after its last use: every verified request extends it, so only a
// sign-out or this long without use ends it.
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Cover the Convex V8 action's user and system time budgets before allowing a takeover.
const OIDC_RENEWAL_LEASE_MS = (30 + 5) * 60 * 1000;

export function sessionUsePatch(now: number) {
  return { lastUsedAt: now, expiresAt: now + SESSION_TTL_MS };
}

type StoredAuthSession = {
  _id: string;
  userId: string;
  expiresAt: number;
  revokedAt?: number;
};

export function verifyRealtimeConvexToken({
  providedToken,
  expectedToken,
}: {
  providedToken: string | undefined;
  expectedToken: string | undefined;
}): boolean {
  if (!providedToken || !expectedToken) {
    return false;
  }

  const providedBytes = new TextEncoder().encode(providedToken);
  const expectedBytes = new TextEncoder().encode(expectedToken);
  let difference = providedBytes.length ^ expectedBytes.length;
  const length = Math.max(providedBytes.length, expectedBytes.length);

  for (let index = 0; index < length; index += 1) {
    difference |= (providedBytes[index] ?? 0) ^ (expectedBytes[index] ?? 0);
  }

  return difference === 0;
}

export function requireRealtimeConvexToken(serviceToken: string): void {
  if (
    !verifyRealtimeConvexToken({
      providedToken: serviceToken,
      expectedToken: process.env[REALTIME_CONVEX_TOKEN_ENV_VAR]?.trim(),
    })
  ) {
    throw new Error("Unauthorized");
  }
}

export function evaluateSessionTokenHashVerification<SessionId extends string>(
  session: (StoredAuthSession & { _id: SessionId }) | null | undefined,
  now: number,
):
  | { result: { ok: false } }
  | {
      result: { ok: true; sessionId: string; userId: string; expiresAt: number };
      sessionId: SessionId;
      patch: { lastUsedAt: number; expiresAt: number };
    } {
  if (!session || session.revokedAt !== undefined || session.expiresAt <= now) {
    return { result: { ok: false } };
  }

  const patch = sessionUsePatch(now);
  return {
    result: {
      ok: true,
      sessionId: String(session._id),
      userId: session.userId,
      expiresAt: patch.expiresAt,
    },
    sessionId: session._id,
    patch,
  };
}

export function evaluateSessionByIdValidation(
  session: StoredAuthSession | null | undefined,
  now: number,
): { ok: false } | { ok: true; userId: string; expiresAt: number } {
  if (!session || session.revokedAt !== undefined || session.expiresAt <= now) {
    return { ok: false };
  }

  return { ok: true, userId: session.userId, expiresAt: session.expiresAt };
}

export const getSessionByTokenHash = internalQuery({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("authSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
  },
});

export const verifySessionTokenHash = mutation({
  args: {
    serviceToken: v.string(),
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireRealtimeConvexToken(args.serviceToken);

    const session = await ctx.db
      .query("authSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    const now = Date.now();
    const verification = evaluateSessionTokenHashVerification(session, now);

    if (!("patch" in verification)) {
      return verification.result;
    }

    await ctx.db.patch(verification.sessionId, verification.patch);

    return verification.result;
  },
});

export const validateSessionById = query({
  args: {
    serviceToken: v.string(),
    sessionId: v.id("authSessions"),
  },
  handler: async (ctx, args) => {
    requireRealtimeConvexToken(args.serviceToken);

    const session = await ctx.db.get(args.sessionId);
    return evaluateSessionByIdValidation(session, Date.now());
  },
});

export const createSession = internalMutation({
  args: {
    userId: v.string(),
    tokenHash: v.string(),
    expiresAt: v.number(),
    oidcRefreshHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const id = await ctx.db.insert("authSessions", {
      userId: args.userId,
      tokenHash: args.tokenHash,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: args.expiresAt,
      oidcRefreshHash: args.oidcRefreshHash,
    });

    return { id };
  },
});

async function findPreviousOidcSession(db: DatabaseReader, tokenHash: string, now: number) {
  const session = await db
    .query("authSessions")
    .withIndex("by_oidcRenewalTokenHash", (q) => q.eq("oidcRenewalReceipt.tokenHash", tokenHash))
    .unique();
  const receipt = session?.oidcRenewalReceipt;
  if (!session || !receipt || session.revokedAt !== undefined || receipt.recoverUntil <= now) {
    return null;
  }
  return { session, receipt };
}

export const getPreviousOidcSessionForLogout = internalQuery({
  args: { tokenHash: v.string() },
  handler: async ({ db }, { tokenHash }) =>
    (await findPreviousOidcSession(db, tokenHash, Date.now()))?.session ?? null,
});

export const beginOidcRenewal = internalMutation({
  args: { userId: v.string(), tokenHash: v.string(), refreshHash: v.string() },
  returns: v.union(
    v.object({ status: v.literal("replay"), receipt: oidcRenewalReceipt }),
    v.object({ status: v.literal("refused") }),
    v.object({ status: v.literal("busy") }),
    v.object({ status: v.literal("started"), id: v.id("authSessions"), leaseUntil: v.number() }),
  ),
  handler: async ({ db }, { userId, tokenHash, refreshHash }) => {
    const now = Date.now();
    const session = await db
      .query("authSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (!session) {
      const previous = await findPreviousOidcSession(db, tokenHash, now);
      if (previous?.session.userId === userId && previous.receipt.refreshHash === refreshHash) {
        return { status: "replay" as const, receipt: previous.receipt };
      }
      return { status: "refused" as const };
    }
    if (
      session.userId !== userId ||
      session.revokedAt !== undefined ||
      session.oidcRefreshHash !== refreshHash
    ) {
      return { status: "refused" as const };
    }
    if (session.oidcRenewalLeaseUntil !== undefined && session.oidcRenewalLeaseUntil > now) {
      return { status: "busy" as const };
    }

    // Coalesce in-flight requests and let retries recover if an action stops before releasing its lease.
    const leaseUntil = now + OIDC_RENEWAL_LEASE_MS;
    await db.patch(session._id, { oidcRenewalLeaseUntil: leaseUntil });
    return { status: "started" as const, id: session._id, leaseUntil };
  },
});

export const releaseOidcRenewal = internalMutation({
  args: { id: v.id("authSessions"), leaseUntil: v.number() },
  handler: async ({ db }, { id, leaseUntil }) => {
    const session = await db.get(id);
    if (session?.oidcRenewalLeaseUntil === leaseUntil) {
      await db.patch(id, { oidcRenewalLeaseUntil: undefined });
    }
  },
});

export const renewOidcSession = internalMutation({
  args: {
    id: v.id("authSessions"),
    receipt: oidcRenewalReceipt,
    nextRefreshHash: v.string(),
    nextTokenHash: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.id);
    // A successful exchange can commit as long as its verified input pair is still current.
    if (
      !session ||
      session.revokedAt !== undefined ||
      session.tokenHash !== args.receipt.tokenHash ||
      session.oidcRefreshHash !== args.receipt.refreshHash
    ) {
      return false;
    }
    await ctx.db.patch(args.id, {
      oidcRefreshHash: args.nextRefreshHash,
      oidcRenewalLeaseUntil: undefined,
      oidcRenewalReceipt: args.receipt,
      tokenHash: args.nextTokenHash,
      expiresAt: args.receipt.recoverUntil,
      lastUsedAt: Date.now(),
    });
    return true;
  },
});

export const touchSession = internalMutation({
  args: {
    id: v.id("authSessions"),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, sessionUsePatch(Date.now()));
  },
});

function sessionRevocationPatch(revokedAt: number) {
  return { revokedAt, oidcRenewalLeaseUntil: undefined, oidcRenewalReceipt: undefined };
}

export const revokeSessionsForUser = internalMutation({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const sessions = await ctx.db
      .query("authSessions")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .collect();

    const revokedAt = Date.now();
    for (const session of sessions) {
      if (session.revokedAt) {
        continue;
      }

      await ctx.db.patch(session._id, sessionRevocationPatch(revokedAt));
    }
  },
});

export const revokeSession = internalMutation({
  args: {
    id: v.id("authSessions"),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, sessionRevocationPatch(Date.now()));
  },
});

export const OIDC_LOGIN_TTL_MS = 10 * 60 * 1000;
export const OIDC_HANDOFF_TTL_MS = 60 * 1000;

const oidcClientValidator = v.union(v.literal("web"), v.literal("ios"));

// Admission control for the unauthenticated start route. A single owner never has many
// logins in flight, so at most 20 unexpired rows exist, about 120 an hour: within what the
// hourly cleanup deletes.
export const OIDC_PENDING_LOGIN_LIMIT = 20;

export const createOidcLogin = internalMutation({
  args: {
    stateHash: v.string(),
    codeVerifier: v.string(),
    nonce: v.string(),
    client: oidcClientValidator,
    handoffChallenge: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const pending = await ctx.db
      .query("oidcLogins")
      .withIndex("by_expiresAt", (q) => q.gt("expiresAt", now))
      .take(OIDC_PENDING_LOGIN_LIMIT);
    if (pending.length >= OIDC_PENDING_LOGIN_LIMIT) {
      return { admitted: false };
    }

    await ctx.db.insert("oidcLogins", { ...args, expiresAt: now + OIDC_LOGIN_TTL_MS });
    return { admitted: true };
  },
});

// The callback's single use of a state: an unknown, expired or already consumed state
// returns null, and a live one is marked consumed in the same transaction.
export const consumeOidcLoginByState = internalMutation({
  args: {
    stateHash: v.string(),
  },
  handler: async (ctx, args) => {
    const login = await ctx.db
      .query("oidcLogins")
      .withIndex("by_stateHash", (q) => q.eq("stateHash", args.stateHash))
      .unique();
    const now = Date.now();
    if (!login || login.consumedAt !== undefined || login.expiresAt <= now) {
      return null;
    }

    await ctx.db.patch(login._id, { consumedAt: now });
    return {
      id: login._id,
      codeVerifier: login.codeVerifier,
      nonce: login.nonce,
      client: login.client,
    };
  },
});

export const storeOidcHandoffCode = internalMutation({
  args: {
    id: v.id("oidcLogins"),
    handoffCodeHash: v.string(),
    oidcRefreshToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, {
      handoffCodeHash: args.handoffCodeHash,
      oidcRefreshToken: args.oidcRefreshToken,
      expiresAt: Date.now() + OIDC_HANDOFF_TTL_MS,
    });
  },
});

// Any redemption attempt burns the code, so a wrong verifier cannot be retried.
export const redeemOidcHandoffCode = internalMutation({
  args: {
    handoffCodeHash: v.string(),
    handoffChallenge: v.string(),
  },
  handler: async (ctx, args) => {
    const login = await ctx.db
      .query("oidcLogins")
      .withIndex("by_handoffCodeHash", (q) => q.eq("handoffCodeHash", args.handoffCodeHash))
      .unique();
    if (!login) {
      return { ok: false as const };
    }

    await ctx.db.delete(login._id);
    const ok =
      login.client === "ios" &&
      login.expiresAt > Date.now() &&
      login.handoffChallenge === args.handoffChallenge;
    return ok
      ? { ok: true as const, refreshToken: login.oidcRefreshToken }
      : { ok: false as const };
  },
});

export const deleteExpiredOidcLogins = internalMutation({
  args: {},
  handler: async (ctx) => {
    // ponytail: 500 rows per hourly run; a backlog drains over later runs.
    const expired = await ctx.db
      .query("oidcLogins")
      .withIndex("by_expiresAt", (q) => q.lte("expiresAt", Date.now()))
      .take(500);
    for (const login of expired) {
      await ctx.db.delete(login._id);
    }
  },
});
