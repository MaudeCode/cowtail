import { useState, type ReactNode } from "react";

import IconButton from "./IconButton";

// What a setting does, behind a question mark beside its name.
export default function Help({ topic, children }: { topic: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex">
      <IconButton
        icon="help"
        label={`About ${topic}`}
        small
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <span
          role="note"
          className="absolute top-full left-0 z-10 mt-1.5 w-[240px] max-w-[calc(100vw-32px)] rounded-[10px] border border-gray-200 bg-surface-2 p-2.5 font-sans text-[0.75rem] tracking-normal normal-case text-txt shadow-[0_14px_34px_#000c]"
        >
          {children}
        </span>
      )}
    </span>
  );
}
