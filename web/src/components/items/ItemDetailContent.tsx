import type {
  ItemGetResponse,
  ItemGraphRange,
  ItemLink,
  ItemRecord,
  PriorOccurrence,
} from "@maudecode/cowtail-protocol";
import { itemGraphRanges } from "@maudecode/cowtail-protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Badge, DataTable, Icon, KeyValue, MetricGraph, Section, StatusDot } from "../ui";
import { formatDuration, formatShortDate } from "../../lib/format";
import {
  outcomeTone,
  standingPresentation,
  stateLabel,
  stateTone,
  urgencyTone,
} from "../../lib/itemPresentation";
import { itemGraphQuery } from "../../lib/queries";
import ItemActions from "./ItemActions";
import { incidentPath } from "./ItemRow";
import { textButton } from "./RunScriptButton";
import Timeline from "./Timeline";

// Links as buttons that open in a new tab, each with its label.
export function LinkButtons({ links }: { links: ItemLink[] }) {
  if (links.length === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {links.map((link) => (
        <a
          key={link.url + link.label}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`${textButton} inline-flex items-center gap-1.5 no-underline`}
        >
          {link.label}
          <Icon name="link" className="size-3 text-gray-600" />
        </a>
      ))}
    </div>
  );
}

function Finding({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="text-[0.7rem] text-gray-600">{label}</div>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
    </div>
  );
}

// Where the item stands, in the server's word: what Hermes is doing or found and did, its
// facts as chips, and what the owner can do now.
function Standing({ item, offersRead }: { item: ItemRecord; offersRead: boolean }) {
  const standing = item.standing && standingPresentation[item.standing];
  const result = item.investigationResult;
  const availableActions = item.availableActions?.filter(
    ({ type }) => offersRead || type !== "read",
  );
  return (
    <section className="mt-5 grid gap-2.5 border-y border-line py-3">
      {standing && (
        <h2 className="flex flex-wrap items-baseline justify-between gap-x-3 text-base font-semibold">
          <span className="flex items-center gap-2">
            <StatusDot tone={standing.tone} />
            {standing.label}
          </span>
          {item.resolvedAfterMs !== undefined && (
            <span className="text-xs font-normal text-gray-600">
              after {formatDuration(item.resolvedAfterMs)}
            </span>
          )}
        </h2>
      )}
      {item.latestUpdate && !item.outcome && (
        <p className="text-gray-600 [overflow-wrap:anywhere]">{item.latestUpdate.text}</p>
      )}
      {result?.rootCause && <Finding label="Root cause" text={result.rootCause} />}
      {result?.action && <Finding label="Action" text={result.action} />}
      {result?.ownerNote && <Finding label="Your note" text={result.ownerNote} />}
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge>{item.kind}</Badge>
          {item.urgency !== "whenever" && (
            <Badge tone={urgencyTone[item.urgency]}>
              {item.critical ? "critical" : item.urgency}
            </Badge>
          )}
          {/* The heading already says how a finished item ended. */}
          {item.state !== "open" && !item.outcome && stateLabel(item) !== item.standing && (
            <Badge tone={stateTone[item.state]}>{stateLabel(item)}</Badge>
          )}
          {item.occurrenceCount > 1 && <Badge>{`${item.occurrenceCount} times`}</Badge>}
          {item.incident && (
            <Link
              to={incidentPath(item.incident.id)}
              title={`Open incident ${item.incident.title}`}
              className="hover:underline"
            >
              <Badge>
                <Icon name="layers" className="size-3" />
                {item.incident.title}
              </Badge>
            </Link>
          )}
        </div>
        <ItemActions item={{ ...item, availableActions }} />
      </div>
    </section>
  );
}

// One earlier firing, as the server chose to show it: when, how it ended, why, and the
// commit that fixed it.
function PriorOccurrenceRow({ prior }: { prior: PriorOccurrence }) {
  return (
    <tr>
      <td className="whitespace-nowrap text-gray-600 tabular-nums">
        {formatShortDate(prior.firedAt)}
      </td>
      <td>
        <Badge tone={outcomeTone[prior.outcome]}>{prior.outcome}</Badge>
      </td>
      <td>{prior.cause}</td>
      <td className="whitespace-nowrap text-right text-gray-600 tabular-nums">
        {prior.fixCommit?.slice(0, 7) ?? "–"}
      </td>
    </tr>
  );
}

// The alert's own metric, labelled with the expression drawn. Hidden when the server has no
// graph for the item, or cannot be reached for one.
function MetricGraphSection({ id }: { id: string }) {
  const [range, setRange] = useState<ItemGraphRange>("6h");
  const { data } = useQuery({ ...itemGraphQuery(id, range), placeholderData: (last) => last });
  if (!data?.available) return null;
  return (
    <Section
      label={<span className="break-all">{data.query}</span>}
      detail={
        <fieldset className="-my-1 flex overflow-hidden rounded-full bg-fill p-0.5">
          <legend className="sr-only">Range</legend>
          {itemGraphRanges.map((option) => (
            <label
              key={option}
              className="w-10 cursor-pointer rounded-full py-0.5 text-center text-[0.68rem] text-gray-600 has-checked:bg-surface-2 has-checked:font-semibold has-checked:text-txt has-focus-visible:outline"
            >
              <input
                type="radio"
                name="graph-range"
                value={option}
                checked={option === range}
                onChange={() => setRange(option)}
                className="sr-only"
              />
              {option}
            </label>
          ))}
        </fieldset>
      }
    >
      <MetricGraph graph={data} />
    </Section>
  );
}

// What an item's page says under its title, on its own page and on the page of its message,
// answer first: its body, where it stands, its links and details, the fix, then the timeline,
// graph and past occurrences.
export default function ItemDetailContent({
  detail,
  showsBody = true,
  offersRead = false,
}: {
  detail: ItemGetResponse;
  // The message page has already shown its own body.
  showsBody?: boolean;
  // Opening the page reads the item, so it offers Read only when that failed.
  offersRead?: boolean;
}) {
  const { item, events, fixes = [], priorOccurrences = [] } = detail;
  const context = (item.contextOrder ?? Object.keys(item.context)).flatMap((key) =>
    item.context[key] === undefined ? [] : [[key, item.context[key]] as const],
  );
  return (
    <>
      {showsBody && item.body && (
        <p className="my-4 whitespace-pre-wrap text-base [overflow-wrap:anywhere]">{item.body}</p>
      )}
      <Standing item={item} offersRead={offersRead} />
      <LinkButtons links={item.links} />
      {context.length > 0 && (
        <Section label="Details">
          <div className="my-2 flex flex-wrap gap-1.5">
            {context.map(([key, value]) => (
              <Badge key={key} raw className="whitespace-normal [overflow-wrap:anywhere]">
                {key}={value}
              </Badge>
            ))}
          </div>
        </Section>
      )}
      {fixes.length > 0 && (
        <Section label="Fix">
          {fixes.map((fix) => (
            <KeyValue key={fix.id} label={fix.description}>
              <span className="font-mono">{fix.commit?.slice(0, 7) ?? fix.scope}</span>
            </KeyValue>
          ))}
        </Section>
      )}
      <Section label="Timeline">
        <Timeline events={events} />
      </Section>
      <MetricGraphSection id={item.id} />
      {priorOccurrences.length > 0 && (
        <Section label="Past occurrences">
          <DataTable>
            {priorOccurrences.map((prior) => (
              <PriorOccurrenceRow key={prior.alertId} prior={prior} />
            ))}
          </DataTable>
        </Section>
      )}
    </>
  );
}
