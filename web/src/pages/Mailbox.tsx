import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { ItemStatus, MailboxRow } from "@maudecode/cowtail-protocol";
import {
  mailDetail,
  mailPages,
  senderList,
  useMarkAllRead,
  useReadingAll,
  useReadSwitch,
} from "../lib/mailbox";
import { ActionError, Empty, Icon, IconButton, QueryError } from "../components/ui";
import ListFilter from "../components/ui/ListFilter";
import { SourceRow } from "../components/items/ItemRow";
import SourceIcon from "../components/items/SourceIcon";
import { QuickMute } from "../components/items/SenderControls";
import ItemDetailContent, { LinkButtons } from "../components/items/ItemDetailContent";
import SenderTitle, { MessageTime, senderURL } from "../components/items/SenderTitle";
import { deliveryLine, itemStatusMark, toneText } from "../lib/itemPresentation";
import { itemQuery } from "../lib/queries";

const listScrollPositions = new Map<string, number>();

function messageURL(id: string) {
  return "/messages/" + encodeURIComponent(id);
}
function StatusMark({ status }: { status?: ItemStatus }) {
  if (!status) return null;
  const mark = itemStatusMark[status];
  return <Icon name={mark.icon} label={mark.label} className={`size-3.5 ${toneText[mark.tone]}`} />;
}

function MessageRow({ message }: { message: MailboxRow }) {
  const read = useReadSwitch(message.id, message);
  const [menu, setMenu] = useState(false);
  const location = useLocation();
  return (
    <li>
      <SourceRow
        icon={
          <Link
            to={senderURL(message.source.slug)}
            title={`Messages from ${message.source.displayName}`}
            aria-label={`Messages from ${message.source.displayName}`}
          >
            <SourceIcon source={message.source} large />
          </Link>
        }
        actions={
          <IconButton
            icon="more"
            label={`Actions for ${message.hasTitle ? message.title : message.source.displayName}`}
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          />
        }
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <Link
            className="text-xs font-semibold text-gray-600 hover:underline"
            to={senderURL(message.source.slug)}
          >
            {message.source.displayName}
          </Link>
          <span className="flex items-center gap-1.5">
            <StatusMark status={message.itemStatus} />
            <MessageTime at={message.receivedAt} />
          </span>
        </div>
        <Link
          to={messageURL(message.id)}
          onClick={() => listScrollPositions.set(location.key, window.scrollY)}
          state={{ from: location.pathname + location.search }}
          className="block py-0.5 [overflow-wrap:anywhere]"
        >
          <span className={`block text-[0.95rem] ${read.unread ? "font-semibold" : ""}`}>
            {read.unread && (
              <span
                aria-label="Unread"
                className="mr-1.5 inline-block size-1.5 rounded-full bg-accent align-middle"
              />
            )}
            {message.hasTitle ? message.title : message.bodyPreview}
          </span>
          {message.hasTitle && message.bodyPreview && (
            <span className="line-clamp-2 text-gray-600">{message.bodyPreview}</span>
          )}
        </Link>
      </SourceRow>
      {menu && (
        <div className="ml-10 mt-2 flex items-center gap-2">
          <IconButton
            icon={read.unread ? "check" : "mail"}
            label={read.unread ? "Mark read" : "Mark unread"}
            onClick={() => read.mutation.mutate(read.unread)}
          />
          <QuickMute slug={message.source.slug} />
          {message.workload && <QuickMute slug={message.source.slug} workload={message.workload} />}
        </div>
      )}
      <ActionError error={read.error} />
    </li>
  );
}
export default function Mailbox() {
  const { batchId } = useParams();
  const [params, setParams] = useSearchParams();
  const filter = new URLSearchParams();
  for (const key of ["q", "source", "unread"]) {
    const value = params.get(key);
    if (value) filter.set(key, value);
  }
  const messages = useInfiniteQuery(mailPages(filter.toString(), batchId));
  const senders = useQuery(senderList());
  const set = (key: string, value: string) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const pages = messages.data?.pages;
  const rows = pages?.flatMap((p) => p.messages) ?? [];
  const readAll = useMarkAllRead();
  const readingAll = useReadingAll();
  const covered = rows.filter((m) => m.unread && readingAll(m)).length;
  const badge = pages?.[0]?.badge;
  const offered = pages?.[0]?.readAll;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = messages;
  useEffect(() => {
    if (
      pages?.at(-1)?.messages.length === 0 &&
      hasNextPage &&
      !isFetchingNextPage &&
      !messages.error
    )
      void fetchNextPage();
  }, [pages, hasNextPage, isFetchingNextPage, fetchNextPage, messages.error]);
  const location = useLocation();
  const once = useRef(false);
  useEffect(() => {
    const top = listScrollPositions.get(location.key);
    if (rows.length && !once.current && top !== undefined) {
      once.current = true;
      listScrollPositions.delete(location.key);
      window.scrollTo(0, top);
    }
  }, [rows.length, location.key]);
  return (
    <article className="mx-auto w-full max-w-3xl pb-10">
      <div className="flex items-center justify-between gap-4 border-b border-line pt-7 pb-3">
        <h1 className="text-2xl font-semibold">{batchId ? "Batch messages" : "All messages"}</h1>
        {batchId ? (
          <Link to="/" title="All messages" aria-label="All messages">
            <Icon name="inbox" />
          </Link>
        ) : (
          <Link to="/activity" title="Activity" aria-label="Activity">
            <Icon name="layers" />
          </Link>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 py-2">
        <ListFilter
          chips={Array.from(filter).map(([key, value]) => ({
            key,
            text:
              key === "unread"
                ? "Unread"
                : key === "source"
                  ? (senders.data?.find((s) => s.slug === value)?.displayName ?? value)
                  : value,
            remove: () => set(key, ""),
          }))}
        >
          <input
            className="mail-field"
            type="search"
            aria-label="Search messages"
            placeholder="Search messages"
            value={filter.get("q") ?? ""}
            onChange={(e) => set("q", e.target.value)}
          />
          <select
            className="mail-field"
            aria-label="Sender"
            value={filter.get("source") ?? ""}
            onChange={(e) => set("source", e.target.value)}
          >
            <option value="">All senders</option>
            {senders.data?.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.displayName}
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={filter.get("unread") === "true"}
              onChange={(e) => set("unread", e.target.checked ? "true" : "")}
            />{" "}
            Unread only
          </label>
        </ListFilter>
        <div className="flex items-center gap-2">
          {badge !== undefined && (
            <span className="text-xs text-gray-600">{Math.max(0, badge - covered)} unread</span>
          )}
          {offered && !readAll.mutation.isPending && (
            <IconButton
              icon="check"
              label="Mark all as read"
              onClick={() => readAll.mutation.mutate(offered)}
            />
          )}
        </div>
      </div>
      <ActionError error={readAll.error} />
      {messages.error && <QueryError error={messages.error} />}
      {messages.isLoading && <output>Loading messages…</output>}
      {pages?.[0]?.historyPending && <output>Importing earlier messages…</output>}
      <ul>
        {rows.map((m) => (
          <MessageRow key={m.id} message={m} />
        ))}
      </ul>
      {pages && !rows.length && !hasNextPage && !pages[0].historyPending && (
        <Empty>{filter.size ? "No matching messages." : "No messages yet."}</Empty>
      )}
      {hasNextPage && (
        <IconButton
          icon="down"
          label="Load more messages"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
        />
      )}
    </article>
  );
}

export function MessageDetail() {
  const { id = "" } = useParams(),
    location = useLocation(),
    navigate = useNavigate();
  const message = useQuery(mailDetail(id));
  const detail = message.data;
  const read = useReadSwitch(id, detail);
  const itemId = detail?.itemId ?? "";
  const item = useQuery({ ...itemQuery(itemId), enabled: itemId !== "" });
  const opened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (detail && opened.current !== id) {
      opened.current = id;
      // A cached read flag can predate a change on another device. Opening is an idempotent write.
      read.mutation.mutate(true);
    }
  }, [id, detail, read.mutation]);
  if (message.error && !detail) return <QueryError error={message.error} />;
  if (!detail) return <output>Loading message…</output>;
  return (
    <article className="mx-auto max-w-3xl pt-6 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <IconButton
          icon="reply"
          label="Back to messages"
          onClick={() => (location.state?.from ? navigate(-1) : navigate("/"))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <QuickMute key={detail.source.slug} slug={detail.source.slug} />
          {detail.workload && (
            <QuickMute
              key={detail.workload.key}
              slug={detail.source.slug}
              workload={detail.workload}
            />
          )}
          <IconButton
            icon={read.unread ? "check" : "mail"}
            label={read.unread ? "Mark read" : "Mark unread"}
            onClick={() => read.mutation.mutate(read.unread)}
          />
        </div>
      </div>
      <SenderTitle
        source={detail.source}
        at={detail.receivedAt}
        title={detail.hasTitle ? detail.title : undefined}
        accessory={detail.itemStatus && <StatusMark status={detail.itemStatus} />}
      >
        <p className="mt-1 text-xs text-gray-600">
          {deliveryLine(detail.delivery, detail.source.displayName)}
        </p>
      </SenderTitle>
      <p className="my-4 whitespace-pre-wrap text-base [overflow-wrap:anywhere]">{detail.body}</p>
      {item.data ? (
        <ItemDetailContent detail={item.data} showsBody={false} />
      ) : (
        // An item's links follow its standing. Without one, the message's own links show.
        (!detail.itemId || item.error) && <LinkButtons links={detail.links} />
      )}
      <ActionError error={read.error} />
    </article>
  );
}
