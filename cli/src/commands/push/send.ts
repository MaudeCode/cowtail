import { Command, Option } from "clipanion";

import { pushResultSchema, pushSendRequestSchema } from "@maudecode/cowtail-protocol";

import { formatIssueList, validationError } from "../../lib/errors.ts";
import { postJson } from "../../lib/http.ts";
import { JsonCommand } from "../../lib/output.ts";
import { parseJsonObject, requireNonEmptyString } from "../../lib/parse.ts";

export const PUSH_SEND_DESCRIPTION = `Send a push notification to a Cowtail user.`;

export class PushSendCommand extends JsonCommand {
  static paths = [[`push`, `send`]];

  static usage = Command.Usage({
    category: `Commands`,
    description: PUSH_SEND_DESCRIPTION,
  });

  priority = Option.String("--priority", { description: "normal, urgent or critical." });
  source = Option.String("--source", {
    description: "Registered sender slug. Defaults to manual.",
  });
  idempotencyKey = Option.String("--idempotency-key", {
    description: "Reuse this key when retrying the same send.",
  });

  userId = Option.String(`--user-id`, {
    description: `Required. Apple sub or Cowtail user ID.`,
  });

  title = Option.String(`--title`, {
    description: `Required. Notification title.`,
  });

  body = Option.String(`--body`, {
    description: `Required. Notification body.`,
  });

  data = Option.String(`--data`, {
    description: `JSON object payload.`,
  });

  async execute(): Promise<void> {
    const payloadResult = pushSendRequestSchema.safeParse({
      source: this.source,
      priority: this.priority,
      idempotencyKey: this.idempotencyKey,
      userId: requireNonEmptyString(this.userId, "user ID"),
      title: requireNonEmptyString(this.title, "title"),
      body: requireNonEmptyString(this.body, "body"),
      data: parseJsonObject(this.data, "data"),
    });

    if (!payloadResult.success) {
      throw validationError(formatIssueList(payloadResult.error.issues));
    }

    const response = pushResultSchema.parse(
      await postJson("/api/push/send", payloadResult.data, { requireServiceAuth: true }),
    );

    this.printSuccess(
      `Sent push to ${response.userId} (${response.sent} sent, ${response.failed} failed)`,
      response,
    );
  }
}
