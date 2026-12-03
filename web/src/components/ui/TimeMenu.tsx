import { useState, type ReactNode } from "react";

import { formatReturnTime } from "../../lib/format";

// A popover of the server's time choices under a small heading, each with the time it ends at,
// then anything the caller adds. It opens below its trigger's `relative` parent, on the right.
export default function TimeMenu({
  label,
  choices,
  busy = null,
  onPick,
  onClose,
  children,
}: {
  label: string;
  choices: { key: string; label: string; at?: number }[];
  busy?: string | null;
  onPick: (key: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [now] = useState(() => Date.now());
  return (
    <dialog
      open
      aria-label={label}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      className="absolute top-full right-0 left-auto z-10 m-0 mt-1.5 grid w-[300px] grid-cols-[minmax(0,1fr)] max-w-[calc(100vw-32px)] rounded-[10px] border border-gray-200 bg-surface-2 px-3 pt-1 pb-2 text-txt shadow-[0_14px_34px_#000c]"
    >
      <h3 className="py-1.5 font-mono text-[0.6rem] font-normal uppercase tracking-[0.13em] text-gray-600">
        {label}
      </h3>
      {choices.map((choice) => (
        <button
          key={choice.key}
          type="button"
          disabled={busy !== null}
          aria-busy={busy === choice.key}
          onClick={() => onPick(choice.key)}
          className="flex cursor-pointer items-center justify-between gap-3 border-b border-line py-1.5 text-left text-[0.8rem] disabled:cursor-default disabled:opacity-50"
        >
          <span>{choice.label}</span>
          {choice.at !== undefined && (
            <span className="font-mono text-[0.7rem] text-gray-600">
              {formatReturnTime(choice.at, now)}
            </span>
          )}
        </button>
      ))}
      {children}
    </dialog>
  );
}
