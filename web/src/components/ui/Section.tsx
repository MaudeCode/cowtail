import type { ReactNode } from "react";

import { errorMessage } from "../../lib/api";

// A section is a sentence case heading in the text face over rows or a table split by hairlines.
// `help` is a question mark beside the name, the only place a sentence about the section goes.
export function SectionLabel({
  label,
  help,
  detail,
}: {
  label: ReactNode;
  help?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <h2 className="flex items-center gap-2 border-b border-line pt-[18px] pb-1.5 text-[0.8125rem] font-semibold text-txt">
      <span>{label}</span>
      {help}
      {detail !== undefined && (
        <span className="ml-auto flex items-center gap-2 font-normal text-gray-600 tabular-nums">
          {detail}
        </span>
      )}
    </h2>
  );
}

export default function Section({
  label,
  help,
  detail,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section>
      <SectionLabel label={label} help={help} detail={detail} />
      {children}
    </section>
  );
}

// One label and value, split from the next by a hairline. A row is its name and its control:
// what a setting does goes in `help`, a question mark beside the name, never a line under it.
export function KeyValue({
  label,
  help,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-b border-line py-1.5">
      <div className={help ? "flex min-w-0 items-center gap-1.5" : "min-w-0"}>
        {label}
        {help}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 text-right text-gray-600">
        {children}
      </div>
    </div>
  );
}

// Command output: a monospace block that wraps instead of scrolling sideways.
export const outputBlock =
  "rounded-lg bg-fill px-2.5 py-2 font-mono text-[0.7rem] leading-[1.45] whitespace-pre-wrap text-txt [overflow-wrap:anywhere]";

export function Empty({ children }: { children: ReactNode }) {
  return <p className="border-b border-line py-2 text-[0.8rem] text-gray-600">{children}</p>;
}

// A refused or failed action, under the control that sent it.
export function ActionError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-[0.7rem] text-accent">
      {errorMessage(error)}
    </p>
  );
}

export function QueryError({ error }: { error: unknown }) {
  return (
    <p role="alert" className="py-2 text-[0.8rem] text-accent">
      {errorMessage(error)}
    </p>
  );
}
