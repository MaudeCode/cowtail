import type { SourceInfo } from "@maudecode/cowtail-protocol";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import SourceIcon from "./SourceIcon";

export function senderURL(slug: string) {
  return "/?" + new URLSearchParams({ source: slug }).toString();
}

export function MessageTime({ at }: { at: number }) {
  const date = new Date(at);
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString()}
      className="shrink-0 text-[0.7rem] text-gray-600"
    >
      {date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </time>
  );
}

// The top of a page being read, a message or an item: who sent it and when, then its title
// and the line under it. `accessory` sits at the end of the sender's row.
export default function SenderTitle({
  source,
  at,
  title,
  accessory,
  children,
}: {
  source: SourceInfo;
  at: number;
  title?: string;
  accessory?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="mt-5 flex items-center gap-3">
        <SourceIcon source={source} large />
        <Link to={senderURL(source.slug)} className="font-medium hover:underline">
          {source.displayName}
        </Link>
        <MessageTime at={at} />
        {accessory && <div className="ml-auto">{accessory}</div>}
      </div>
      {title && <h1 className="mt-4 text-2xl font-semibold [overflow-wrap:anywhere]">{title}</h1>}
      {children}
    </>
  );
}
