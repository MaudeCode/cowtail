import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import type { ServiceNotificationPreference } from "@maudecode/cowtail-protocol";
import { senderList, useSenderSwitch } from "../../lib/mailbox";
import { ActionError, Empty, IconButton, Section, Switch, QueryError } from "../ui";
import ListFilter from "../ui/ListFilter";
import SourceIcon from "./SourceIcon";

const modes = { all: "Notifications on", urgent_only: "Urgent only", muted: "Muted" } as const;
export function SenderControls({
  source,
  quick = false,
}: {
  source: ServiceNotificationPreference;
  quick?: boolean;
}) {
  const { shown, mutation } = useSenderSwitch(source);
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
        <ActionError error={mutation.error} />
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
      <ActionError error={mutation.error} />
    </div>
  );
}
export function QuickMute({ slug }: { slug: string }) {
  const services = useQuery(senderList());
  const source = services.data?.find((s) => s.slug === slug);
  if (services.error) return <QueryError error={services.error} />;
  return source ? <SenderControls source={source} quick /> : null;
}

export function SenderSettings() {
  const [params, setParams] = useSearchParams();
  const q = params.get("serviceSearch") ?? "",
    mode = params.get("serviceMode") ?? "";
  const filter = new URLSearchParams();
  if (q) filter.set("q", q);
  if (mode) filter.set("mode", mode);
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
    <Section label="Services">
      <div className="mt-2">
        <ListFilter
          chips={Array.from(filter).map(([key, value]) => ({
            key,
            text: key === "mode" ? (modes[value as keyof typeof modes] ?? value) : value,
            remove: () => update(key === "mode" ? "serviceMode" : "serviceSearch", ""),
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
