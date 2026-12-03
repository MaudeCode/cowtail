import {
  mailboxPageResponseSchema,
  mailboxMessageResponseSchema,
  mailboxReadResponseSchema,
  mailboxBatchResponseSchema,
  servicePreferencesPageSchema,
  servicePreferenceResponseSchema,
  type ServiceNotificationPreference,
  type ServicePreferenceUpdate,
  type MailboxRow,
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

function updateReadRows(client: QueryClient, id: string, state: ReadState, badge?: number) {
  client.setQueriesData<InfiniteData<{ messages: MailboxRow[]; badge?: number }>>(
    { queryKey: ["mailbox", "list"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          ...(badge !== undefined && page.badge !== undefined ? { badge } : {}),
          messages: page.messages.map((message) =>
            message.id === id ? { ...message, ...state } : message,
          ),
        })),
      },
  );
}

export function useReadSwitch(id: string, message: ReadState | undefined) {
  const unread = message?.unread ?? false;
  const client = useQueryClient();
  const key = ["mailbox-read", id];
  const pending = useMutationState({
    filters: { mutationKey: key, status: "pending" },
    select: (m) => m.state.variables as boolean,
  });
  const mutation = useMutation({
    mutationKey: key,
    scope: { id: "mailbox-read/" + id },
    mutationFn: (read: boolean) =>
      api(MAIL + "/" + encodeURIComponent(id) + "/read", mailboxReadResponseSchema, {
        method: "PUT",
        body: { read },
      }),
    onSuccess: (data) => {
      client.setQueryData(mailDetail(id).queryKey, data.message);
      updateReadRows(
        client,
        data.message.id,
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
      updateReadRows(client, id, { unread: !read, confirmationPending: true });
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

type SenderUpdate = ServicePreferenceUpdate;
type ShownSender = ServiceNotificationPreference & { confirmationPending?: boolean };

// A write of the main switch replaces the end of any mute with the chosen option's.
function applySenderUpdate(source: ShownSender, update: SenderUpdate): ShownSender {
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
    mutationFn: (body: SenderUpdate) =>
      api(SERVICES + "/" + encodeURIComponent(source.slug), servicePreferenceResponseSchema, {
        method: "PUT",
        body,
      }),
    onSuccess: ({ service }) => {
      client.setQueriesData<ServiceNotificationPreference[]>({ queryKey: ["senders"] }, (rows) =>
        rows?.map((r) => (r.slug === service.slug ? service : r)),
      );
    },
    onError: async (error, update) => {
      if (refused(error)) return;
      await client.cancelQueries({ queryKey: ["senders"] }, { revert: false });
      client.setQueriesData<ShownSender[]>({ queryKey: ["senders"] }, (rows) =>
        rows?.map((row) =>
          row.slug === source.slug
            ? { ...applySenderUpdate(row, update), confirmationPending: true }
            : row,
        ),
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["senders"] }),
  });
  const shown = pending.reduce(applySenderUpdate, source);
  return {
    shown,
    mutation,
    error: shown.confirmationPending
      ? new Error("Waiting for Cowtail to confirm this setting.")
      : refused(mutation.error)
        ? mutation.error
        : null,
  };
}
