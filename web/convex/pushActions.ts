"use node";

import { criticalAlertPayload } from "@maudecode/cowtail-protocol";
import { connect, type IncomingHttpHeaders } from "node:http2";
import { createPrivateKey, sign } from "node:crypto";

import { internalAction } from "./_generated/server";
import { v } from "convex/values";
import {
  apnsPriorityValidator,
  apnsPushTypeValidator,
  apsExtrasValidator,
  parseApnsEnvironment,
  type ApnsDelivery,
  type ApnsEnvironment,
  type ApsExtras,
  type PushData,
} from "./apns";

// A background push carries no alert, so it has no title or body.
type SendApnsNotificationArgs = ApnsDelivery & {
  deviceToken: string;
  title?: string;
  body?: string;
  data?: PushData;
  aps?: ApsExtras;
};

type ApnsConfig = {
  keyId: string;
  teamId: string;
  topic: string;
  environment: ApnsEnvironment;
  authKeyP8: string;
};

type ApnsSuccess = {
  status: number;
  apnsId?: string;
};

class ApnsError extends Error {
  status?: number;
  reason?: string;

  constructor(message: string, options?: { status?: number; reason?: string }) {
    super(message);
    this.name = "ApnsError";
    this.status = options?.status;
    this.reason = options?.reason;
  }
}

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new ApnsError(`Missing required APNs env var: ${name}`);
  }
  return value;
}

function getApnsConfig(): ApnsConfig {
  return {
    keyId: getRequiredEnv("APNS_KEY_ID"),
    teamId: getRequiredEnv("APNS_TEAM_ID"),
    topic: getRequiredEnv("APNS_TOPIC"),
    environment: parseApnsEnvironment(process.env.APNS_ENV),
    authKeyP8: getRequiredEnv("APNS_AUTH_KEY_P8"),
  };
}

function base64UrlEncode(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function createApnsJwt(config: ApnsConfig): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const payload = base64UrlEncode(
    JSON.stringify({ iss: config.teamId, iat: Math.floor(Date.now() / 1000) }),
  );
  const unsignedToken = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(unsignedToken), {
    key: createPrivateKey(config.authKeyP8),
    dsaEncoding: "ieee-p1363",
  });

  return `${unsignedToken}.${base64UrlEncode(signature)}`;
}

function getApnsOrigin(environment: ApnsConfig["environment"]): string {
  return environment === "production"
    ? "https://api.push.apple.com"
    : "https://api.sandbox.push.apple.com";
}

export function buildApnsPayload(args: SendApnsNotificationArgs): string {
  const customData = { ...args.data };
  delete customData.aps;
  const extras = args.aps ?? {};
  if (args.pushType === "background") {
    return JSON.stringify({ ...customData, aps: { "content-available": 1 } });
  }

  return JSON.stringify({
    ...customData,
    aps: {
      alert: {
        title: args.title,
        body: args.body,
      },
      sound:
        extras.interruptionLevel === criticalAlertPayload["interruption-level"]
          ? criticalAlertPayload.sound
          : "default",
      "mutable-content": extras.mutableContent,
      "interruption-level": extras.interruptionLevel,
      "thread-id": extras.threadId,
      badge: extras.badge,
      category: extras.category,
    },
  });
}

/** The headers that say how APNs delivers the push; an alert at once unless told otherwise. */
export function apnsDeliveryHeaders({
  pushType = "alert",
  priority = 10,
  data,
  aps,
}: ApnsDelivery & { data?: PushData; aps?: ApsExtras }) {
  // Only server-categorized mailbox alerts carry a trusted message identity. Threads
  // and sender keys can span many distinct alerts and must never replace one another.
  const id = data?.mailboxMessageId;
  const collapse =
    pushType === "alert" &&
    aps?.category &&
    typeof id === "string" &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(id);
  return {
    "apns-push-type": pushType,
    "apns-priority": String(priority),
    ...(collapse ? { "apns-collapse-id": id } : {}),
  };
}

async function sendApnsNotification(args: SendApnsNotificationArgs): Promise<ApnsSuccess> {
  const config = getApnsConfig();
  const origin = getApnsOrigin(config.environment);
  const jwt = createApnsJwt(config);
  const payload = buildApnsPayload(args);

  return await new Promise<ApnsSuccess>((resolve, reject) => {
    const client = connect(origin);
    let status = 0;
    let responseBody = "";
    let apnsId: string | undefined;
    let settled = false;

    const cleanup = () => {
      if (!client.closed && !client.destroyed) {
        client.close();
      }
    };

    client.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      reject(new ApnsError(`APNs connection error: ${error.message}`));
    });

    const request = client.request({
      ":method": "POST",
      ":path": `/3/device/${args.deviceToken}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": config.topic,
      ...apnsDeliveryHeaders(args),
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload).toString(),
    });

    request.setEncoding("utf8");

    request.on("response", (headers: IncomingHttpHeaders) => {
      status = Number(headers[":status"] ?? 0);
      const headerValue = headers["apns-id"];
      apnsId =
        typeof headerValue === "string"
          ? headerValue
          : Array.isArray(headerValue)
            ? headerValue[0]
            : undefined;
    });

    request.on("data", (chunk: string) => {
      responseBody += chunk;
    });

    request.on("end", () => {
      cleanup();
      if (settled) return;
      settled = true;

      if (status >= 200 && status < 300) {
        resolve({ status, apnsId });
        return;
      }

      let reason: string | undefined;
      if (responseBody) {
        try {
          const parsed = JSON.parse(responseBody) as { reason?: string };
          reason = parsed.reason;
        } catch {
          // Ignore parse failures and fall back to the raw body.
        }
      }

      reject(
        new ApnsError(
          `APNs request failed${reason ? `: ${reason}` : responseBody ? `: ${responseBody}` : ""}`,
          { status, reason },
        ),
      );
    });

    request.on("error", (error: Error) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(new ApnsError(`APNs request error: ${error.message}`));
    });

    request.end(payload);
  });
}

function isPushData(value: unknown): value is PushData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const sendApnsToDevice = internalAction({
  args: {
    deviceToken: v.string(),
    title: v.optional(v.string()),
    body: v.optional(v.string()),
    data: v.optional(v.any()),
    aps: v.optional(apsExtrasValidator),
    pushType: v.optional(apnsPushTypeValidator),
    priority: v.optional(apnsPriorityValidator),
  },
  handler: async (_ctx, args) => {
    const data = isPushData(args.data) ? args.data : undefined;

    try {
      const response = await sendApnsNotification({
        deviceToken: args.deviceToken,
        title: args.title,
        body: args.body,
        data,
        aps: args.aps,
        pushType: args.pushType,
        priority: args.priority,
      });

      return {
        ok: true,
        status: response.status,
        apnsId: response.apnsId,
      };
    } catch (error) {
      const apnsError =
        error instanceof ApnsError
          ? error
          : new ApnsError(error instanceof Error ? error.message : String(error));

      return {
        ok: false,
        status: apnsError.status,
        reason: apnsError.reason,
        error: apnsError.message,
      };
    }
  },
});
