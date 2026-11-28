import {
  mailboxPageResponseSchema,
  mailboxMessageResponseSchema,
  mailboxReadResponseSchema,
  mailboxBatchResponseSchema,
  servicePreferencesPageSchema,
  servicePreferenceResponseSchema,
  type ServiceNotificationPreference,
} from "@maudecode/cowtail-protocol";
import {
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "./api";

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

export function useReadSwitch(id: string, unread: boolean) {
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
    onSuccess: (data) => client.setQueryData(mailDetail(id).queryKey, data.message),
    onSettled: () => client.invalidateQueries({ queryKey: ["mailbox"] }),
  });
  return { unread: pending.length ? !pending[pending.length - 1] : unread, mutation };
}

type SenderUpdate = {
  field: "notificationsEnabled" | "allowUrgentWhileMuted";
  enabled: boolean;
  expectedRevision?: number;
};
export function useSenderSwitch(source: ServiceNotificationPreference) {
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
    onSettled: () => client.invalidateQueries({ queryKey: ["senders"] }),
  });
  const shown = { ...source };
  for (const p of pending) shown[p.field] = p.enabled;
  if (pending.length)
    shown.mode = shown.notificationsEnabled
      ? "all"
      : shown.allowUrgentWhileMuted
        ? "urgent_only"
        : "muted";
  return { shown, mutation };
}
