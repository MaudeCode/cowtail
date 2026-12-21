import {
  deliveryPriorities,
  type NotificationPreferences,
  type QuietHours,
} from "@maudecode/cowtail-protocol";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Badge, Help, IconButton, KeyValue, QueryError, Section, Switch } from "../components/ui";
import { SenderSettings } from "../components/items/SenderControls";
import { urgencyTone } from "../lib/itemPresentation";
import { sessionQuery, usePreferencesUpdate, useSignOut } from "../lib/queries";

const field =
  "h-[26px] rounded-lg border border-gray-200 bg-surface-2 px-2 text-[0.75rem] text-txt";

const DEFAULT_QUIET_HOURS = { start: "22:00", end: "07:00" };

function QuietHoursFields({
  hours,
  save,
}: {
  hours: QuietHours;
  save: (hours: QuietHours) => void;
}) {
  const [timeZone, setTimeZone] = useState(hours.timeZone);
  return (
    <KeyValue label="From · to · time zone">
      <input
        type="time"
        aria-label="Quiet hours start"
        value={hours.start}
        onChange={(event) => event.target.value && save({ ...hours, start: event.target.value })}
        className={`${field} font-mono`}
      />
      <input
        type="time"
        aria-label="Quiet hours end"
        value={hours.end}
        onChange={(event) => event.target.value && save({ ...hours, end: event.target.value })}
        className={`${field} font-mono`}
      />
      <input
        aria-label="Time zone"
        list="time-zones"
        value={timeZone}
        onChange={(event) => setTimeZone(event.target.value)}
        onBlur={() => timeZone !== hours.timeZone && save({ ...hours, timeZone })}
        className={`${field} w-36`}
      />
      <datalist id="time-zones">
        {Intl.supportedValuesOf("timeZone").map((zone) => (
          <option key={zone} value={zone}>
            {zone}
          </option>
        ))}
      </datalist>
    </KeyValue>
  );
}

// The server's order, then any key the owner just added and the server has not listed yet.
function shownOrder(overrides: NotificationPreferences["urgencyOverrides"], order: string[]) {
  const listed = order.filter((name) => name in overrides);
  const added = Object.keys(overrides).filter((name) => !order.includes(name));
  return [...listed, ...added].map((name) => [name, overrides[name]] as const);
}

function Overrides({
  overrides,
  critical = [],
  order,
  save,
}: {
  overrides: NotificationPreferences["urgencyOverrides"];
  critical?: string[];
  order: string[];
  save: (overrides: NotificationPreferences["urgencyOverrides"], critical: string[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [urgency, setUrgency] = useState<(typeof deliveryPriorities)[number]>("whenever");
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!key.trim()) return;
    const name = key.trim();
    const next = critical.filter((value) => value !== name);
    if (urgency === "critical") next.push(name);
    save({ ...overrides, [name]: urgency === "critical" ? "now" : urgency }, next);
    setKey("");
    setAdding(false);
  };
  const remove = (name: string) => {
    const { [name]: _removed, ...rest } = overrides;
    save(
      rest,
      critical.filter((value) => value !== name),
    );
  };

  return (
    <Section
      label="Urgency overrides"
      help={
        <Help topic="urgency overrides">
          Gives a service, or one kind of its messages, its own urgency:{" "}
          <span className="font-mono">factory</span>, or{" "}
          <span className="font-mono">hermes:failure</span>.
        </Help>
      }
      detail={
        <IconButton
          icon="plus"
          label="Add override"
          small
          aria-expanded={adding}
          onClick={() => setAdding(!adding)}
        />
      }
    >
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Source or source:kind</th>
            <th scope="col">Urgency</th>
            <th scope="col" className="w-[26px]">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shownOrder(overrides, order).map(([name, value]) => (
            <tr key={name}>
              <td className="font-mono">{name}</td>
              <td>
                <Badge tone={urgencyTone[value]}>
                  {critical.includes(name) ? "critical" : value}
                </Badge>
              </td>
              <td>
                <IconButton
                  icon="x"
                  label={`Remove override ${name}`}
                  small
                  onClick={() => remove(name)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && (
        <form onSubmit={add} className="flex items-center gap-1.5 py-2">
          <input
            aria-label="Source or source:kind"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className={`${field} min-w-0 flex-1 font-mono`}
          />
          <select
            aria-label="Urgency"
            value={urgency}
            onChange={(event) => setUrgency(event.target.value as typeof urgency)}
            className={field}
          >
            {deliveryPriorities.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <IconButton type="submit" icon="check" label="Save override" disabled={!key.trim()} />
        </form>
      )}
    </Section>
  );
}

export default function Settings() {
  const { data: session } = useQuery(sessionQuery);
  const update = usePreferencesUpdate();
  const signOut = useSignOut();
  if (!session) return null;
  const { preferences } = session;
  const hours = preferences.quietHours;

  // The iOS app's order: Account, Services, Notifications, Urgency overrides.
  return (
    <div className="grid gap-x-[30px] min-[960px]:grid-cols-2">
      <div>
        <Section label="Account">
          <KeyValue label="Session">
            <Badge tone="ok">Active</Badge>
            <IconButton
              icon="out"
              label="Sign out"
              tone="bare"
              disabled={signOut.isPending}
              onClick={() => signOut.mutate()}
            />
          </KeyValue>
          {signOut.error && <QueryError error={signOut.error} />}
        </Section>
        <SenderSettings />
      </div>
      <div>
        <Section label="Notifications">
          <KeyValue
            label="Quiet hours"
            help={
              <Help topic="quiet hours">
                Holds back <span className="text-warn">today</span> pushes between these times.{" "}
                <span className="text-accent">now</span> always pushes.
              </Help>
            }
          >
            <Switch
              label="Quiet hours"
              checked={hours !== null}
              onChange={(on) =>
                update.mutate({
                  quietHours: on
                    ? {
                        ...DEFAULT_QUIET_HOURS,
                        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                      }
                    : null,
                })
              }
            />
          </KeyValue>
          {hours && (
            <QuietHoursFields
              key={hours.timeZone}
              hours={hours}
              save={(quietHours) => update.mutate({ quietHours })}
            />
          )}
          <KeyValue
            label="Require Face ID for approvals"
            help={
              <Help topic="Face ID for approvals">
                Approvals, and scripts that ask to confirm, need Face ID, so only the iOS app sends
                them.
              </Help>
            }
          >
            <Switch
              label="Require Face ID for approvals"
              checked={preferences.requireAuthForApprovals}
              onChange={(requireAuthForApprovals) => update.mutate({ requireAuthForApprovals })}
            />
          </KeyValue>
          <KeyValue label="Daily roundup">
            <Switch
              label="Daily roundup"
              checked={preferences.dailyRoundupEnabled}
              onChange={(dailyRoundupEnabled) => update.mutate({ dailyRoundupEnabled })}
            />
          </KeyValue>
          {update.error && <QueryError error={update.error} />}
        </Section>
        <Overrides
          overrides={preferences.urgencyOverrides}
          order={session.urgencyOverrideOrder}
          critical={preferences.criticalOverrides}
          save={(urgencyOverrides, criticalOverrides) =>
            update.mutate({ urgencyOverrides, criticalOverrides })
          }
        />
      </div>
    </div>
  );
}
