"use client";

import { useState } from "react";
import { Popover } from "antd";
import { Check, Copy, ExternalLink, Globe, RefreshCw } from "lucide-react";
import type { Publication, Version } from "./types";
import { cn, formatTime } from "./utils";
import { useCloseOnWindowBlur } from "./useCloseOnWindowBlur";

type Props = {
  publication?: Publication | null;
  current?: Version;
  busy?: boolean;
  onPublish: () => void | Promise<void>;
  onUnpublish: () => void | Promise<void>;
};

export default function PublishControl({ publication, current, busy = false, onPublish, onUnpublish }: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const pub = publication ?? null;
  const stale = !!pub && !!current && pub.version_id !== current.id;
  // 点击预览 iframe 时关闭弹层（iframe 内点击不冒泡到父文档）
  useCloseOnWindowBlur(open, () => {
    setOpen(false);
    setConfirming(false);
  });

  async function copyLink() {
    if (!pub) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/a/${pub.slug}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  }

  const panel = (
    <div role="dialog" aria-label="发布设置" className="w-80 max-w-[calc(100vw-40px)] p-0.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">发布应用</h3>
        {pub && (
          stale ? (
            <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn">有未发布更新</span>
          ) : (
            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">已是最新</span>
          )
        )}
      </div>

      {!pub ? (
        <>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            发布后会生成一个公开链接，任何拿到链接的人都能打开使用。之后的修改和回滚不会自动上线，需要重新发布。
          </p>
          <button
            type="button"
            disabled={busy || !current}
            onClick={() => void onPublish()}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white transition hover:bg-brand-strong disabled:opacity-40"
          >
            <Globe size={14} aria-hidden="true" />
            {current ? `发布当前版本 v${current.seq}` : "暂无可发布版本"}
          </button>
        </>
      ) : (
        <>
          <div className="mt-2 rounded-lg border border-line bg-subtle px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span>线上版本 v{pub.version_seq}</span>
              <span className="text-[11px] text-faint">{formatTime(pub.updated_at)}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-panel px-2 py-1.5 text-xs text-ink" title={`/a/${pub.slug}`}>
                /a/{pub.slug}
              </code>
              <button
                type="button"
                aria-label="复制链接"
                title="复制链接"
                onClick={copyLink}
                className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-panel text-muted transition hover:bg-subtle hover:text-ink"
              >
                {copied ? <Check size={14} className="text-brand" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              </button>
              <a
                href={`/a/${pub.slug}`}
                target="_blank"
                rel="noreferrer"
                aria-label="打开线上页"
                title="打开线上页"
                className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-panel text-muted transition hover:bg-subtle hover:text-ink"
              >
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            </div>
            {copied && <span className="mt-1 block text-[11px] text-brand" role="status">链接已复制</span>}
          </div>

          {stale && current && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onPublish()}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white transition hover:bg-brand-strong disabled:opacity-40"
            >
              <RefreshCw size={14} aria-hidden="true" />
              重新发布当前版本 v{current.seq}
            </button>
          )}
          {!stale && current && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              当前版本 v{current.seq} 已是最新线上版本。后续修改不会自动上线。
            </p>
          )}
          {stale && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              线上仍在使用版本 v{pub.version_seq}，当前最新是版本 {current?.seq}。
            </p>
          )}

          <div className="mt-3 flex justify-end border-t border-line pt-2.5">
            {confirming ? (
              <div className="flex w-full items-center justify-between gap-2 text-xs text-muted">
                <span>取消后链接会立即失效</span>
                <div className="flex shrink-0 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    className="rounded-md border border-line px-2 py-1 text-ink transition hover:bg-subtle"
                  >
                    再想想
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      await onUnpublish();
                      setConfirming(false);
                    }}
                    className="rounded-md bg-danger px-2 py-1 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                  >
                    确认取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className="text-xs text-danger transition hover:underline disabled:opacity-40"
              >
                取消发布
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );

  return (
    <Popover
      content={panel}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setConfirming(false);
      }}
    >
      <button
        type="button"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition",
          pub ? "bg-subtle text-ink hover:bg-line" : "text-brand hover:bg-brand-soft",
        )}
      >
        <Globe size={13} aria-hidden="true" />
        {pub ? (
          <>
            已发布 v{pub.version_seq}
            {stale && <span className="ml-0.5 rounded bg-warn-soft px-1 py-0.5 text-[10px] font-medium text-warn">有更新</span>}
          </>
        ) : (
          "发布"
        )}
      </button>
    </Popover>
  );
}
