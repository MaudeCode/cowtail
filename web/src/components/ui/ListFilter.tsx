import { useState, type ReactNode } from "react";
import { Badge, Icon, IconButton } from "./index";
export default function ListFilter({
  chips,
  children,
}: {
  chips: { key: string; text: string; remove: () => void }[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex flex-wrap items-center gap-1.5">
      <IconButton
        icon="filter"
        label="Filter"
        tone={chips.length ? "yes" : "plain"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      {chips.map((c) => (
        <Badge key={c.key}>
          {c.text}
          <button
            type="button"
            title={`Remove ${c.key} filter`}
            aria-label={`Remove ${c.key} filter`}
            onClick={c.remove}
          >
            <Icon name="x" className="size-3" />
          </button>
        </Badge>
      ))}
      {open && (
        <dialog
          open
          aria-label="Filter"
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
          }}
          className="absolute top-full left-0 z-10 m-0 mt-1.5 grid w-[270px] max-w-[calc(100vw-32px)] gap-2 rounded-[10px] border border-gray-200 bg-surface-2 p-3 text-txt shadow-[0_14px_34px_#000c]"
        >
          {children}
        </dialog>
      )}
    </div>
  );
}
