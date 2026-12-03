import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  SERVICE_COUNT_WINDOW_DAYS,
  type MuteDuration,
  type ServiceNotificationPreference,
  type Workload,
} from "@maudecode/cowtail-protocol";
import { formatReturnTime } from "../../lib/format";
import { muteDurationLabel } from "../../lib/itemPresentation";
import { senderList, useSenderSwitch, type SenderUpdate } from "../../lib/mailbox";
import { ActionError, Empty, Help, IconButton, Section, Switch, QueryError, TimeMenu } from "../ui";
import ListFilter from "../ui/ListFilter";
import SourceIcon from "./SourceIcon";

const modes = { all: "Notifications on", urgent_only: "Urgent only", muted: "Muted" } as const;

// When a temporary mute ends: its row's short status.
const muteEnd = (source: ServiceNotificationPreference) =>
  source.mutedUntil === undefined ? undefined : `Until ${formatReturnTime(source.mutedUntil)}`;

// The quick mute's status beside its bell: a temporary mute's end, else the mode.
const muteStatus = (source: ServiceNotificationPreference) => muteEnd(source) ?? modes[source.mode];

// The mute control's menu: the server's durations with the time each would end.
function MuteMenu({
  source,
  onPick,
  onClose,
}: {
  source: ServiceNotificationPreference;
  onPick: (duration: MuteDuration) => void;
  onClose: () => void;
}) {
  return (
    <TimeMenu
      label={`Mute ${source.displayName}`}
      choices={source.muteOptions.map((option) => ({
        key: option.duration,
        label: muteDurationLabel[option.duration],
        at: option.until,
      }))}
      onPick={(key) => onPick(key as MuteDuration)}
      onClose={onClose}
    />
  );
}

const sorts = { notifications: "Most notifications" } as const;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// A notification switch change that offers Undo while the service still holds the revision it made.
function useUndoable(mutation: ReturnType<typeof useSenderSwitch>["mutation"], revision?: number) {
  const [undo, setUndo] = useState<{ update: SenderUpdate; name: string; revision: number }>();
  function change(update: SenderUpdate, name: string) {
    setUndo(undefined);
    mutation.mutate(update, {
      onSuccess: ({ service }) => {
        if (service.revision !== undefined)
          setUndo({
            update: { ...update, enabled: !update.enabled },
            name,
            revision: service.revision,
          });
      },
    });
  }
  const offered = undo?.revision === revision ? undo : undefined;
  const button = offered && (
    <IconButton
      icon="reply"
      label={`Undo change to ${offered.name}`}
      onClick={() => {
        mutation.mutate({ ...offered.update, expectedRevision: offered.revision });
        setUndo(undefined);
      }}
    />
  );
  return { change, changed: offered !== undefined, name: offered?.name, button };
}

// One workload's mute inside its service, from a message: no durations, Undo by revision.
function WorkloadMute({
  source,
  workload,
}: {
  source: ServiceNotificationPreference;
  workload: Workload;
}) {
  const { shown, mutation, error, workloadEnabled } = useSenderSwitch(source);
  const undo = useUndoable(mutation, shown.revision);
  const enabled = workloadEnabled(workload);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <IconButton
        icon={enabled ? "mute" : "bell"}
        label={`${enabled ? "Mute" : "Unmute"} ${workload.name}`}
        onClick={() =>
          undo.change({ field: "notificationsEnabled", enabled: !enabled, workload }, workload.name)
        }
      />
      {/* Beside the service's own bell, the name says which workload this one mutes. */}
      <span className="text-xs text-gray-600">{workload.name}</span>
      {(!enabled || undo.changed) && <output>{enabled ? modes.all : modes.muted}</output>}
      {undo.button}
      <ActionError error={error} />
    </div>
  );
}

export function SenderControls({
  source,
  quick = false,
}: {
  source: ServiceNotificationPreference;
  quick?: boolean;
}) {
  const { shown, mutation, error } = useSenderSwitch(source);
  const workloadUndo = useUndoable(mutation, shown.revision);
  const [undo, setUndo] = useState<{
    enabled: boolean;
    mutedUntil?: number;
    revision: number;
  } | null>(null);
  const [menu, setMenu] = useState(false);
  const name = source.displayName;
  // Muting asks how long first; unmuting saves at once.
  function setEnabled(enabled: boolean, duration?: MuteDuration) {
    setMenu(false);
    const { notificationsEnabled: was, mutedUntil } = shown;
    setUndo(null);
    mutation.mutate(
      { field: "notificationsEnabled", enabled, duration },
      {
        onSuccess: ({ service }) => {
          if (quick && service.revision !== undefined)
            setUndo({ enabled: was, mutedUntil, revision: service.revision });
        },
      },
    );
  }
  const toggle = () => (shown.notificationsEnabled ? setMenu(!menu) : setEnabled(true));
  const muteMenu = menu && (
    <MuteMenu
      source={shown}
      onPick={(duration) => setEnabled(false, duration)}
      onClose={() => setMenu(false)}
    />
  );
  if (quick)
    return (
      <div className="relative flex flex-wrap items-center gap-2">
        <IconButton
          icon={shown.notificationsEnabled ? "mute" : "bell"}
          label={`${shown.notificationsEnabled ? "Mute" : "Unmute"} ${name}`}
          aria-haspopup={shown.notificationsEnabled ? "dialog" : undefined}
          aria-expanded={shown.notificationsEnabled ? menu : undefined}
          onClick={toggle}
        />
        {(!shown.notificationsEnabled || undo) && <output>{muteStatus(shown)}</output>}
        {undo && undo.revision === shown.revision && (
          <IconButton
            icon="reply"
            label={`Undo change to ${name}`}
            onClick={() => {
              mutation.mutate({
                field: "notificationsEnabled",
                enabled: undo.enabled,
                mutedUntil: undo.mutedUntil,
                expectedRevision: undo.revision,
              });
              setUndo(null);
            }}
          />
        )}
        {muteMenu}
        <ActionError error={error} />
      </div>
    );
  return (
    <div className="border-b border-line py-3">
      <div className="relative flex items-center gap-2.5">
        <SourceIcon source={shown} />
        <span className="min-w-0 flex-1 font-medium">{name}</span>
        {/* The switch says muted; only a temporary mute's end is said in words. */}
        {!shown.notificationsEnabled && muteEnd(shown) && (
          <span className="text-xs text-gray-600">{muteEnd(shown)}</span>
        )}
        <span
          className="text-xs text-gray-600 tabular-nums"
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
          onChange={toggle}
        />
        {muteMenu}
      </div>
      {!shown.notificationsEnabled && (
        <div className="ml-8 mt-2 flex items-center justify-between gap-2 text-xs">
          <span>Allow urgent alerts</span>
          <Switch
            label={`Allow urgent alerts for ${name}`}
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
      {shown.mutedWorkloads?.map((w) => (
        <div key={w.key} className="ml-8 mt-2 flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 [overflow-wrap:anywhere]">{w.name}</span>
          <Switch
            label={`Notifications for ${w.name}`}
            checked={w.notificationsEnabled}
            onChange={(enabled) =>
              workloadUndo.change({ field: "notificationsEnabled", enabled, workload: w }, w.name)
            }
          />
        </div>
      ))}
      {/* An unmuted workload's row is gone; the name says what Undo brings back. */}
      {workloadUndo.button && (
        <div className="ml-8 mt-2 flex items-center gap-2 text-xs">
          {workloadUndo.button}
          <span className="[overflow-wrap:anywhere]">{workloadUndo.name}</span>
        </div>
      )}
      <ActionError error={error} />
    </div>
  );
}
export function QuickMute({ slug, workload }: { slug: string; workload?: Workload }) {
  const services = useQuery(senderList());
  const source = services.data?.find((s) => s.slug === slug);
  if (services.error && !source) return <QueryError error={services.error} />;
  if (!source) return null;
  return workload ? (
    <WorkloadMute source={source} workload={workload} />
  ) : (
    <SenderControls source={source} quick />
  );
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
      label="Services"
      help={
        <Help topic="service counts">
          The number beside each service counts the notifications it sent in the last{" "}
          {SERVICE_COUNT_WINDOW_DAYS} days. Alert once stops a service from repeating an urgent
          alert.
        </Help>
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
