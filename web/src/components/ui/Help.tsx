import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import IconButton from "./IconButton";

// Shows the note in the top layer once it mounts; jsdom has no popover API, so it is optional.
const show = (note: HTMLElement | null) => {
  if (note && !note.matches(":popover-open")) note.showPopover?.();
};

// What a setting does, behind a question mark beside its name. The note is a native popover, so
// it draws above every row; Escape or a press outside closes it. The web sibling of CowtailHelp.
export default function Help({ topic, children }: { topic: string; children: ReactNode }) {
  const id = useId();
  const anchor = `--help-${id.replace(/\W/g, "")}`;
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent | PointerEvent) => {
      const outside = !wrapper.current?.contains(event.target as Node);
      if (event instanceof KeyboardEvent ? event.key === "Escape" : outside) setOpen(false);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, [open]);
  return (
    <span ref={wrapper} className="inline-flex">
      <IconButton
        icon="help"
        label={`About ${topic}`}
        tone="bare"
        small
        aria-expanded={open}
        aria-controls={id}
        style={{ anchorName: anchor }}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <span
          id={id}
          role="note"
          popover="manual"
          ref={show}
          style={{ positionAnchor: anchor }}
          className="help-note w-[240px] max-w-[calc(100vw-32px)] rounded-[10px] border border-gray-200 bg-surface-2 p-2.5 text-[0.75rem] font-normal text-txt shadow-pop"
        >
          {children}
        </span>
      )}
    </span>
  );
}
