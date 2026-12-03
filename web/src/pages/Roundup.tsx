import { useSearchParams } from "react-router-dom";
import { alertListResponseSchema, fixListResponseSchema } from "@maudecode/cowtail-protocol";
import { useQuery } from "@tanstack/react-query";
import { resolveRoundupWindow } from "../../convex/roundup";
import { api } from "../lib/api";
import { formatTs } from "../lib/format";
import { parseLocalDate, formatDateLocal } from "../lib/dates";
import { Badge, BuildVersion, Section, SeverityLabel } from "../components/ui";
import type { Tone } from "../lib/itemPresentation";
import type { AlertOutcome as Outcome } from "@maudecode/cowtail-protocol";

// Each outcome's heading and the state its colour carries.
const outcomeStyles: Record<Outcome, { label: string; tone: Tone }> = {
  pending: { label: "Pending", tone: "muted" },
  recorded: { label: "Recorded", tone: "muted" },
  fixed: { label: "Fixed", tone: "ok" },
  "self-resolved": { label: "Resolved on its own", tone: "info" },
  noise: { label: "Noise", tone: "muted" },
  escalated: { label: "Escalated", tone: "today" },
};

function formatDateRange(from: string, to: string) {
  const f = parseLocalDate(from);
  const t = parseLocalDate(to);
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  const fromStr = f.toLocaleDateString("en-US", opts);
  const toStr = t.toLocaleDateString("en-US", opts);
  const year = t.toLocaleDateString("en-US", { year: "numeric" });
  if (fromStr === toStr) return `${fromStr}, ${year}`;
  return `${fromStr}–${toStr}, ${year}`;
}

function getDefaultRange() {
  const now = new Date();
  const twoDaysAgo = new Date(now);
  twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
  return {
    from: formatDateLocal(twoDaysAgo),
    to: formatDateLocal(now),
  };
}

export default function Roundup() {
  const [searchParams] = useSearchParams();
  const defaults = getDefaultRange();
  const fromParam = searchParams.get("from") ?? defaults.from;
  const toParam = searchParams.get("to") ?? defaults.to;
  const roundupTimeZone = import.meta.env.VITE_ROUNDUP_TIMEZONE || "America/New_York";
  const roundupWindow = resolveRoundupWindow(fromParam, toParam, roundupTimeZone);

  const range = `?from=${roundupWindow.fromTimestamp}&to=${roundupWindow.toTimestamp}`;
  const { data: alertList, isPending } = useQuery({
    queryKey: ["roundup", "alerts", range],
    queryFn: () => api(`/api/alerts${range}`, alertListResponseSchema),
  });
  const { data: fixList, isPending: fixesPending } = useQuery({
    queryKey: ["roundup", "fixes", range],
    queryFn: () => api(`/api/fixes${range}`, fixListResponseSchema),
  });

  const alerts = alertList?.alerts ?? [];
  const fixes = fixList?.fixes ?? [];

  const stats = {
    total: alerts.length,
    pending: alerts.filter((a) => a.outcome === "pending").length,
    recorded: alerts.filter((a) => a.outcome === "recorded").length,
    fixed: alerts.filter((a) => a.outcome === "fixed").length,
    selfResolved: alerts.filter((a) => a.outcome === "self-resolved").length,
    noise: alerts.filter((a) => a.outcome === "noise").length,
    escalated: alerts.filter((a) => a.outcome === "escalated").length,
    fixes: fixes.length,
  };

  // Group by outcome
  const grouped = alerts.reduce<Record<string, typeof alerts>>((acc, a) => {
    (acc[a.outcome] ??= []).push(a);
    return acc;
  }, {});

  const outcomeOrder: Outcome[] = [
    "pending",
    "escalated",
    "fixed",
    "self-resolved",
    "recorded",
    "noise",
  ];

  const counts: [string, number][] = [
    ["alerts", stats.total],
    ["pending", stats.pending],
    ["recorded", stats.recorded],
    ["fixed", stats.fixed],
    ["resolved on their own", stats.selfResolved],
    ["noise", stats.noise],
    ["escalated", stats.escalated],
    ["fixes", stats.fixes],
  ];

  return (
    <div className="min-h-screen bg-bg text-[0.8125rem] text-txt">
      <main className="mx-auto max-w-[700px] px-[22px] py-8 max-[959px]:px-4 max-[959px]:py-6">
        <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="text-2xl font-bold">Roundup</h1>
          <a href="/" className="text-gray-600 hover:text-txt hover:underline">
            Inbox
          </a>
          <p className="w-full text-gray-600 tabular-nums">
            {formatDateRange(fromParam, toParam)}
            <BuildVersion />
          </p>
        </header>

        {isPending || fixesPending ? (
          <output className="block py-20 text-center text-gray-600">Loading…</output>
        ) : (
          <>
            <p className="flex flex-wrap gap-x-4 gap-y-1 pt-4 text-gray-600">
              {counts.map(([label, value]) => (
                <span key={label}>
                  <b className="mr-1 text-[0.95rem] font-semibold text-txt tabular-nums">{value}</b>
                  {label}
                </span>
              ))}
            </p>

            {outcomeOrder.map((outcome) => {
              const items = grouped[outcome];
              if (!items?.length) return null;
              const style = outcomeStyles[outcome];
              return (
                <Section key={outcome} label={style.label} detail={items.length}>
                  {items
                    .sort((a, b) => a.timestamp - b.timestamp)
                    .map((a) => (
                      <article key={a.id} className="border-b border-line py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={style.tone}>{style.label}</Badge>
                          <SeverityLabel severity={a.severity} />
                          <span className="text-[0.75rem] text-gray-600 tabular-nums">
                            {formatTs(new Date(a.timestamp).toISOString())}
                          </span>
                        </div>
                        <h3 className="mt-1 font-semibold [overflow-wrap:anywhere]">
                          {a.alertname}
                          {a.node && (
                            <span className="ml-2 font-normal text-gray-600">{a.node}</span>
                          )}
                        </h3>
                        <p className="text-gray-600">{a.summary}</p>
                        {a.rootCause && (
                          <p className="mt-1">
                            <span className="font-medium">Root cause: </span>
                            <span className="text-gray-600">{a.rootCause}</span>
                          </p>
                        )}
                        <p className="mt-1">
                          <span className="font-medium">Action: </span>
                          <span className="text-gray-600">{a.action}</span>
                        </p>
                      </article>
                    ))}
                </Section>
              );
            })}

            {fixes.length > 0 && (
              <Section label="Fixes applied" detail={fixes.length}>
                {fixes
                  .sort((a, b) => a.timestamp - b.timestamp)
                  .map((fix) => (
                    <article key={fix.id} className="border-b border-line py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="ok">{fix.scope}</Badge>
                        <span className="text-[0.75rem] text-gray-600 tabular-nums">
                          {formatTs(new Date(fix.timestamp).toISOString())}
                        </span>
                        {fix.commit && (
                          <span className="font-mono text-[0.75rem] text-gray-600">
                            {fix.commit.slice(0, 7)}
                          </span>
                        )}
                      </div>
                      <h3 className="mt-1 font-semibold [overflow-wrap:anywhere]">
                        {fix.description}
                      </h3>
                      {fix.rootCause && (
                        <p className="mt-1">
                          <span className="font-medium">Root cause: </span>
                          <span className="text-gray-600">{fix.rootCause}</span>
                        </p>
                      )}
                    </article>
                  ))}
              </Section>
            )}

            {alerts.length === 0 && fixes.length === 0 && (
              <p className="py-20 text-center text-gray-600">No alerts or fixes in this period</p>
            )}

            <footer className="pt-6 text-center">
              <a href={`/history?from=${fromParam}&to=${toParam}`} className="underline">
                View in History
              </a>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
