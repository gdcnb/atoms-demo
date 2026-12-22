"use client";

import { useEffect, useRef, useState } from "react";
import { Popover } from "antd";
import { Globe, History, Search } from "lucide-react";
import type { Version } from "./types";
import { cn, formatTime } from "./utils";

const RECENT = 5;

type Props = {
  versions: Version[];
  shown: Version;
  current?: Version;
  publishedVersionId?: string | null;
  onSelect: (id: string) => void;
};

export default function VersionSwitcher({ versions, shown, current, publishedVersionId, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }, 40);
    return () => clearTimeout(timer);
  }, [open]);

  const recent = versions.slice(-RECENT);
  const shownInRecent = recent.some((v) => v.id === shown.id);
  const strip = shownInRecent ? recent : [shown, ...recent].sort((a, b) => a.seq - b.seq);
  const showMore = versions.length > RECENT;

  const keyword = query.trim().toLowerCase();
  const filtered = [...versions].reverse().filter((v) =>
    !keyword
    || String(v.seq).includes(keyword)
    || `版本 ${v.seq}`.toLowerCase().includes(keyword)
    || v.summary.toLowerCase().includes(keyword),
  );

  const panel = (
    <div role="dialog" aria-label="版本历史" className="w-80 max-w-[calc(100vw-40px)] p-0.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          <History size={14} aria-hidden="true" />
          版本历史
        </div>
        <span className="text-[11px] text-faint">共 {versions.length} 个版本</span>
      </div>
      <div className="relative mt-2">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
        <input
          autoFocus
          aria-label="搜索版本"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索版本号或摘要…"
          className="w-full rounded-lg border border-line bg-white py-1.5 pl-8 pr-2.5 text-xs text-ink outline-none transition placeholder:text-faint focus:border-brand focus:ring-2 focus:ring-brand/15"
        />
      </div>
      <div ref={listRef} className="scroll-thin mt-2 max-h-80 space-y-1 overflow-y-auto pr-0.5">
        {filtered.length > 0 ? (
          filtered.map((v) => {
            const active = v.id === shown.id;
            const isCurrent = v.id === current?.id;
            const isPublished = v.id === publishedVersionId;
            return (
              <button
                key={v.id}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  onSelect(v.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition",
                  active ? "border-brand/30 bg-brand-soft" : "border-transparent hover:bg-subtle",
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold",
                      active ? "bg-brand text-white" : "border border-line bg-subtle text-ink",
                    )}
                  >
                    版本 {v.seq}
                  </span>
                  {isCurrent && (
                    <span className="rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">当前</span>
                  )}
                  {isPublished && (
                    <span className="rounded-full bg-info-soft px-1.5 py-0.5 text-[10px] font-medium text-info">已发布</span>
                  )}
                  {active && <span className="ml-auto text-[10px] font-medium text-brand">正在查看</span>}
                  {!active && <span className="ml-auto shrink-0 text-[10px] text-faint">{formatTime(v.created_at)}</span>}
                </span>
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs text-ink" title={v.summary}>{v.summary}</span>
                  {active && <span className="shrink-0 text-[10px] text-faint">{formatTime(v.created_at)}</span>}
                </span>
              </button>
            );
          })
        ) : (
          <p className="px-2 py-5 text-center text-xs text-faint">没有匹配的版本</p>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div
        className="scroll-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        role="group"
        aria-label="版本时间线"
      >
        <span className="shrink-0 pr-1 text-[11px] font-medium text-faint">版本</span>
        {strip.map((v, index) => {
          const active = v.id === shown.id;
          const isCurrent = v.id === current?.id;
          const isPublished = v.id === publishedVersionId;
          const hideOnMobile = strip.length > 3 && index < strip.length - 3 && !active && !isCurrent;
          const state = `${isCurrent ? "（当前）" : ""}${isPublished ? "（已发布）" : ""}`;
          return (
            <button
              key={v.id}
              type="button"
              aria-label={`查看版本 ${v.seq}${state}`}
              aria-pressed={active}
              title={`${v.summary}${isCurrent ? " · 当前" : ""}${isPublished ? " · 已发布" : ""}`}
              onClick={() => onSelect(v.id)}
              className={cn(
                hideOnMobile ? "hidden shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition sm:inline-flex" : "inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition",
                active ? "bg-ink text-white" : "text-muted hover:bg-subtle hover:text-ink",
              )}
            >
              版本 {v.seq}
              {isCurrent && (
                <span
                  className={cn("size-1.5 rounded-full", active ? "bg-emerald-300" : "bg-brand")}
                  aria-hidden="true"
                />
              )}
              {isPublished && (
                <Globe size={11} className={active ? "text-sky-200" : "text-info"} aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {showMore && (
        <Popover
          content={panel}
          trigger="click"
          placement="bottomLeft"
          arrow={false}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery("");
          }}
        >
          <button
            type="button"
            title="查看全部版本"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted transition hover:bg-subtle hover:text-ink"
          >
            更多
          </button>
        </Popover>
      )}
    </div>
  );
}
