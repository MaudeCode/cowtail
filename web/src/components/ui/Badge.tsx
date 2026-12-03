import type { ReactNode } from "react";

import { sentenceCase } from "../../lib/format";
import { toneFill, toneText, type Tone } from "../../lib/itemPresentation";

// A chip sits on the raised surface; a state chip takes a wash of its colour.
const toneFillSoft: Record<Tone, string> = {
  now: "bg-accent/15",
  today: "bg-warn/15",
  ok: "bg-ok/15",
  info: "bg-surface-2",
  muted: "bg-surface-2",
};

// A small pill: an outcome, a state, a count or a filter.
// A word the server sends, such as a state or an urgency, reads in sentence case. `raw` keeps an
// identifier, such as a label's key and value, as it is.
export default function Badge({
  children,
  tone = "muted",
  raw = false,
  className = "",
}: {
  children: ReactNode;
  tone?: Tone;
  raw?: boolean;
  className?: string;
}) {
  const text = !raw && typeof children === "string" ? sentenceCase(children) : children;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-[7px] text-[0.6875rem] leading-[18px] tabular-nums ${toneText[tone]} ${toneFillSoft[tone]} ${className}`}
    >
      {text}
    </span>
  );
}

// A small round light in the tone's colour: the cluster's or Hermes's state.
export function StatusDot({ tone }: { tone: Tone }) {
  return <i className={`inline-block size-[7px] shrink-0 rounded-full ${toneFill[tone]}`} />;
}
