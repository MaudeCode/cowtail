import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  SERVICE_COUNT_WINDOW_DAYS,
  type ServiceNotificationPreference,
} from "@maudecode/cowtail-protocol";
import { senderList, useSenderSwitch } from "../../lib/mailbox";
import { ActionError, Empty, Help, IconButton, Section, Switch, QueryError } from "../ui";
import ListFilter from "../ui/ListFilter";
import SourceIcon from "./SourceIcon";

const modes = { all: "Notifications on", urgent_only: "Urgent only", muted: "Muted" } as const;
const sorts = { notifications: "Most notifications" } as const;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export function SenderControls({
  source,
  quick = false,
}: {
  source: ServiceNotificationPreference;
  quick?: boolean;
}) {
  const { shown, mutation, error } = useSenderSwitch(source);
  const [undo, setUndo] = useState<{ enabled: boolean; revision: number } | null>(null);
  const name = source.displayName;
  function flip() {
    const enabled = shown.notificationsEnabled;
    setUndo(null);
    mutation.mutate(
      { field: "notificationsEnabled", enabled: !enabled },
      {
        onSuccess: ({ service }) => {
          if (service.revision !== undefined) setUndo({ enabled, revision: service.revision });
        },
      },
    );
  }
  if (quick)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <IconButton
          icon={shown.notificationsEnabled ? "mute" : "bell"}
          label={`${shown.notificationsEnabled ? "Mute" : "Unmute"} ${name}`}
          onClick={flip}
        />
        {(!shown.notificationsEnabled || undo) && <output>{modes[shown.mode]}</output>}
        {undo && undo.revision === shown.revision && (
          <IconButton
            icon="reply"
            label={`Undo change to ${name}`}
            onClick={() => {
              mutation.mutate({
                field: "notificationsEnabled",
                enabled: undo.enabled,
                expectedRevision: undo.revision,
              });
              setUndo(null);
            }}
          />
        )}
        <ActionError error={error} />
      </div>
    );
  return (
    <div className="border-b border-line py-3">
      <div className="flex items-center gap-2.5">
        <SourceIcon source={shown} />
        <span className="min-w-0 flex-1 font-medium">{name}</span>
        {!shown.notificationsEnabled && (
          <span className="text-xs text-gray-600">{modes[shown.mode]}</span>
        )}
        <span
          className="font-mono text-xs text-gray-600"
          title={`${plural(shown.notificationCount, "notification")}, ${plural(shown.resendCount, "re-send")}`}
        >
          <span aria-hidden="true">{shown.notificationCount}</span>
          <span className="sr-only">
            {`${plural(shown.notificationCount, "notification")} from ${name}, ${plural(shown.resendCount, "re-send")}`}
          </span>
        </span>
        <Switch
          label={`Notifications for ${name}`}
          checked={shown.notificationsEnabled}
          onChange={(enabled) => mutation.mutate({ field: "notificationsEnabled", enabled })}
        />
      </div>
      {!shown.notificationsEnabled && (
        <div className="ml-8 mt-2 flex items-center justify-between gap-2 text-xs">
          <span>Allow urgent alerts while muted</span>
          <Switch
            label={`Allow urgent alerts while ${name} is muted`}
            checked={shown.allowUrgentWhileMuted}
            onChange={(enabled) => mutation.mutate({ field: "allowUrgentWhileMuted", enabled })}
          />
        </div>
      )}
      {shown.alertOnceOffered && (
        <div className="ml-8 mt-2 flex items-center justify-between gap-2 text-xs">
          <span>Alert once</span>
          <Switch
            label={`Alert once for ${name}`}
            checked={shown.alertOnce}
            onChange={(enabled) => mutation.mutate({ field: "alertOnce", enabled })}
          />
        </div>
      )}
      <ActionError error={error} />
    </div>
  );
}
export function QuickMute({ slug }: { slug: string }) {
  const services = useQuery(senderList());
  const source = services.data?.find((s) => s.slug === slug);
  if (services.error && !source) return <QueryError error={services.error} />;
  return source ? <SenderControls source={source} quick /> : null;
}

export function SenderSettings() {
  const [params, setParams] = useSearchParams();
  const q = params.get("serviceSearch") ?? "",
    mode = params.get("serviceMode") ?? "",
    sort = params.get("serviceSort") ?? "";
  const filter = new URLSearchParams();
  if (q) filter.set("q", q);
  if (mode) filter.set("mode", mode);
  if (sort) filter.set("sort", sort);
  const pageParam = { q: "serviceSearch", mode: "serviceMode", sort: "serviceSort" } as const;
  const senders = useQuery(senderList(filter.toString()));
  const update = (key: string, value: string) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  return (
    <Section
      label={
        <span className="flex items-center gap-1.5">
          Services
          <Help topic="service counts">
            The number beside each service counts the notifications it sent in the last{" "}
            {SERVICE_COUNT_WINDOW_DAYS} days. Alert once stops a service from repeating an urgent
            alert.
          </Help>
        </span>
      }
    >
      <div className="mt-2">
        <ListFilter
          chips={Array.from(filter).map(([key, value]) => ({
            key,
            text:
              key === "mode"
                ? (modes[value as keyof typeof modes] ?? value)
                : key === "sort"
                  ? (sorts[value as keyof typeof sorts] ?? value)
                  : value,
            remove: () => update(pageParam[key as keyof typeof pageParam], ""),
          }))}
        >
          <input
            className="mail-field"
            type="search"
            aria-label="Search services"
            placeholder="Search services"
            value={q}
            onChange={(e) => update("serviceSearch", e.target.value)}
          />
          <select
            className="mail-field"
            aria-label="Notification mode"
            value={mode}
            onChange={(e) => update("serviceMode", e.target.value)}
          >
            <option value="">All modes</option>
            {Object.entries(modes).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <select
            className="mail-field"
            aria-label="Sort services"
            value={sort}
            onChange={(e) => update("serviceSort", e.target.value)}
          >
            <option value="">By name</option>
            {Object.entries(sorts).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </ListFilter>
      </div>
      {senders.error && <QueryError error={senders.error} />}
      {senders.data?.map((s) => (
        <SenderControls key={s.slug} source={s} />
      ))}
      {senders.data?.length === 0 && <Empty>No matching services.</Empty>}
    </Section>
  );
}
