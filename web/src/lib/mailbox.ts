import {
  mailboxPageResponseSchema,
  mailboxMessageResponseSchema,
  mailboxReadResponseSchema,
  mailboxReadAllResponseSchema,
  mailboxBatchResponseSchema,
  servicePreferencesPageSchema,
  servicePreferenceResponseSchema,
  type ServiceNotificationPreference,
  type ServicePreferenceUpdate,
  type MailboxRow,
  type MailboxReadAllRequest,
  type Workload,
} from "@maudecode/cowtail-protocol";
import {
  type InfiniteData,
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { api, ApiError } from "./api";

const MAIL = "/api/me/messages";
const SERVICES = "/api/me/notification-preferences/services";

function address(base: string, params: URLSearchParams) {
  return params.size ? base + "?" + params.toString() : base;
}

export const mailPages = (filter: string, batch?: string) =>
  infiniteQueryOptions({
    queryKey: ["mailbox", "list", batch ?? "", filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams(filter);
      if (batch) {
        if (pageParam) params.set("offset", pageParam);
        const b = await api(
          address(MAIL + "/batches/" + encodeURIComponent(batch), params),
          mailboxBatchResponseSchema,
        );
        return {
          messages: b.messages,
          nextCursor: b.nextOffset?.toString(),
          badge: undefined,
          historyPending: false,
          readAll: undefined,
        };
      }
      if (pageParam) params.set("cursor", pageParam);
      return await api(address(MAIL, params), mailboxPageResponseSchema);
    },
    getNextPageParam: (p) => p.nextCursor,
    refetchInterval: (q) => (q.state.data?.pages[0]?.historyPending ? 1000 : 15000),
  });

export const mailDetail = (id: string) =>
  queryOptions({
    queryKey: ["mailbox", "detail", id],
    queryFn: async () =>
      (await api(MAIL + "/" + encodeURIComponent(id), mailboxMessageResponseSchema)).message,
  });
export const senderList = (filter = "") =>
  queryOptions({
    queryKey: ["senders", filter],
    refetchInterval: 15000,
    queryFn: async () => {
      const params = new URLSearchParams(filter);
      const rows: ServiceNotificationPreference[] = [];
      for (;;) {
        const page = await api(address(SERVICES, params), servicePreferencesPageSchema);
        rows.push(...page.services);
        if (!page.nextCursor) return rows;
        params.set("cursor", page.nextCursor);
      }
    },
  });

// A transport failure, a malformed success response, or a server error can follow a
// committed write. Only a later successful read replaces that local projection.
function refused(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

type ReadState = { unread: boolean; confirmationPending?: boolean };
type Listed = Pick<MailboxRow, "receivedAt" | "source">;

function updateReadRows(
  client: QueryClient,
  matches: (message: MailboxRow) => boolean,
  state: ReadState,
  badge?: number,
) {
  client.setQueriesData<InfiniteData<{ messages: MailboxRow[]; badge?: number }>>(
    { queryKey: ["mailbox", "list"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          ...(badge !== undefined && page.badge !== undefined ? { badge } : {}),
          messages: page.messages.map((message) =>
            matches(message) ? { ...message, ...state } : message,
          ),
        })),
      },
  );
}

// The request a first page offers: everything from one sender, or from anyone, up to the newest
// message listed.
type ReadAll = MailboxReadAllRequest;
const readAllKey = ["mailbox-read-all"];
// Every read write waits for the one before it, so Mark all as read and a single message's
// change reach the server in the order the owner made them.
const readScope = { id: "mailbox-read" };
const coveredBy =
  ({ source, before }: ReadAll) =>
  (message: Listed) =>
    message.receivedAt <= before && (source === undefined || message.source.slug === source);

// Whether a Mark all as read on its way covers the message, so it shows read until the answer.
export function useReadingAll() {
  const pending = useMutationState({
    filters: { mutationKey: readAllKey, status: "pending" },
    select: (m) => m.state.variables as ReadAll,
  });
  return (message: Listed) => pending.some((readAll) => coveredBy(readAll)(message));
}

export function useMarkAllRead() {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey: readAllKey,
    scope: readScope,
    mutationFn: (body: ReadAll) =>
      api(MAIL + "/read", mailboxReadAllResponseSchema, { method: "PUT", body }),
    onSuccess: (data, body) =>
      updateReadRows(client, coveredBy(body), { unread: false }, data.badge),
    onError: async (error, body) => {
      if (refused(error)) return;
      // The rows stay read, unconfirmed, until a list read says what the server holds.
      await client.cancelQueries({ queryKey: ["mailbox"] }, { revert: false });
      updateReadRows(client, coveredBy(body), { unread: false, confirmationPending: true });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["mailbox"] }),
  });
  return { mutation, error: refused(mutation.error) ? mutation.error : null };
}

export function useReadSwitch(id: string, message: (ReadState & Listed) | undefined) {
  const readingAll = useReadingAll();
  const unread = (message?.unread ?? false) && !(message && readingAll(message));
  const client = useQueryClient();
  const key = ["mailbox-read", id];
  const pending = useMutationState({
    filters: { mutationKey: key, status: "pending" },
    select: (m) => m.state.variables as boolean,
  });
  const mutation = useMutation({
    mutationKey: key,
    scope: readScope,
    mutationFn: (read: boolean) =>
      api(MAIL + "/" + encodeURIComponent(id) + "/read", mailboxReadResponseSchema, {
        method: "PUT",
        body: { read },
      }),
    onSuccess: (data) => {
      // A read's answer can predate a workload change; the workload's own answers keep it.
      client.setQueryData(mailDetail(id).queryKey, (shown?: typeof data.message) =>
        shown ? { ...data.message, workload: shown.workload } : data.message,
      );
      updateReadRows(
        client,
        (message) => message.id === data.message.id,
        { unread: data.message.unread, confirmationPending: false },
        data.badge,
      );
    },
    onError: async (error, read) => {
      if (refused(error)) return;
      await client.cancelQueries({ queryKey: ["mailbox"] }, { revert: false });
      client.setQueryData(
        mailDetail(id).queryKey,
        (message) => message && { ...message, unread: !read, confirmationPending: true },
      );
      updateReadRows(client, (message) => message.id === id, {
        unread: !read,
        confirmationPending: true,
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["mailbox"] }),
  });
  return {
    unread: pending.length ? !pending[pending.length - 1] : unread,
    mutation,
    error: message?.confirmationPending
      ? new Error("Waiting for Cowtail to confirm read status.")
      : refused(mutation.error)
        ? mutation.error
        : null,
  };
}

// With `workload`, `enabled` is that workload's notifications inside the service; the request
// carries its key.
export type SenderUpdate = Omit<ServicePreferenceUpdate, "workload"> & { workload?: Workload };
type ShownSender = ServiceNotificationPreference & { confirmationPending?: boolean };

// Every listed or opened message about the workload, as the server confirmed it.
function updateWorkloadRows(client: QueryClient, workload: Workload) {
  const apply = (message: MailboxRow) =>
    message.workload?.key === workload.key ? { ...message, workload } : message;
  client.setQueriesData<InfiniteData<{ messages: MailboxRow[] }>>(
    { queryKey: ["mailbox", "list"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({ ...page, messages: page.messages.map(apply) })),
      },
  );
  client.setQueriesData<MailboxRow>({ queryKey: ["mailbox", "detail"] }, (message) =>
    message ? apply(message) : message,
  );
}

// A write of the main switch replaces the end of any mute with the chosen option's.
function applySenderUpdate(source: ShownSender, update: SenderUpdate): ShownSender {
  const { workload } = update;
  if (workload) {
    const others = (source.mutedWorkloads ?? []).filter((w) => w.key !== workload.key);
    const muted = { ...workload, notificationsEnabled: false };
    return { ...source, mutedWorkloads: update.enabled ? others : [...others, muted] };
  }
  const shown = { ...source, [update.field]: update.enabled };
  if (update.field === "notificationsEnabled")
    shown.mutedUntil = update.enabled
      ? undefined
      : (update.mutedUntil ??
        source.muteOptions.find((o) => o.duration === (update.duration ?? "indefinite"))?.until);
  shown.mode = shown.notificationsEnabled
    ? "all"
    : shown.allowUrgentWhileMuted
      ? "urgent_only"
      : "muted";
  return shown;
}

export function useSenderSwitch(source: ShownSender) {
  const client = useQueryClient();
  const key = ["sender-update", source.slug];
  const pending = useMutationState({
    filters: { mutationKey: key, status: "pending" },
    select: (m) => m.state.variables as SenderUpdate,
  });
  const mutation = useMutation({
    mutationKey: key,
    scope: { id: "sender/" + source.slug },
    mutationFn: ({ workload, ...body }: SenderUpdate) =>
      api(SERVICES + "/" + encodeURIComponent(source.slug), servicePreferenceResponseSchema, {
        method: "PUT",
        body: workload ? { ...body, workload: workload.key } : body,
      }),
    onSuccess: async ({ service, workload }) => {
      client.setQueriesData<ServiceNotificationPreference[]>({ queryKey: ["senders"] }, (rows) =>
        rows?.map((r) => (r.slug === service.slug ? service : r)),
      );
      if (!workload) return;
      // A mailbox read that began before this answer cannot bring the old state back.
      await client.cancelQueries({ queryKey: ["mailbox"] }, { revert: false });
      updateWorkloadRows(client, workload);
    },
    onError: async (error, update) => {
      if (refused(error)) return;
      await client.cancelQueries({ queryKey: ["senders"] }, { revert: false });
      // Its messages keep showing the change until a read says what the server holds.
      if (update.workload) {
        await client.cancelQueries({ queryKey: ["mailbox"] }, { revert: false });
        updateWorkloadRows(client, { ...update.workload, notificationsEnabled: update.enabled });
      }
      client.setQueriesData<ShownSender[]>({ queryKey: ["senders"] }, (rows) =>
        rows?.map((row) =>
          row.slug === source.slug
            ? { ...applySenderUpdate(row, update), confirmationPending: true }
            : row,
        ),
      );
    },
    onSettled: (_data, _error, update) =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["senders"] }),
        update.workload && client.invalidateQueries({ queryKey: ["mailbox"] }),
      ]),
  });
  const shown = pending.reduce(applySenderUpdate, source);
  return {
    shown,
    // The server's state of a message's workload, under the owner's own unanswered change.
    workloadEnabled: (workload: Workload) =>
      pending.findLast((update) => update.workload?.key === workload.key)?.enabled ??
      workload.notificationsEnabled,
    mutation,
    error: shown.confirmationPending
      ? new Error("Waiting for Cowtail to confirm this setting.")
      : refused(mutation.error)
        ? mutation.error
        : null,
  };
}
