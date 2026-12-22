"use client";

import { useState } from "react";
import {
  Check,
  CircleAlert,
  Code2,
  Copy,
  Eye,
  History,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
  RotateCcw,
  Wrench,
} from "lucide-react";
import { withRuntime } from "@/lib/preview";
import PublishControl from "./PublishControl";
import type { ProjectDetail, Publication, Version } from "./types";
import { cn, formatTime } from "./utils";

type Props = {
  detail: ProjectDetail | null;
  busy: boolean;
  activeKind?: string | null;
  shown?: Version;
  current?: Version;
  versions: Version[];
  showCode: boolean;
  onToggleCode: () => void;
  onSelectVersion: (id: string) => void;
  onShowCurrent: () => void;
  onRequestRollback: (version: Version) => void;
  appError: string;
  onFixError: () => void;
  publication?: Publication | null;
  publishing: boolean;
  onPublish: () => void | Promise<void>;
  onUnpublish: () => void | Promise<void>;
  onRefreshPreview: () => void;
  previewKey: string;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
};

export default function PreviewPane({
  detail,
  busy,
  activeKind,
  shown,
  current,
  versions,
  showCode,
  onToggleCode,
  onSelectVersion,
  onShowCurrent,
  onRequestRollback,
  appError,
  onFixError,
  publication,
  publishing,
  onPublish,
  onUnpublish,
  onRefreshPreview,
  previewKey,
  iframeRef,
}: Props) {
  const [copied, setCopied] = useState(false);

  async function copyCode() {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.html);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  }

  if (!shown) {
    const waitingPlan = detail && busy && activeKind === "plan";
    const generating = detail && busy && !waitingPlan;
    return (
      <div className="flex h-full min-h-0 flex-col bg-canvas">
        <div className="flex h-11 shrink-0 items-center border-b border-line bg-panel px-4">
          <span className="text-xs font-medium text-faint">预览画布</span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <div className="grid size-14 place-items-center rounded-2xl border border-line bg-panel text-faint shadow-[0_1px_3px_rgba(15,23,42,0.05)]">
            {generating || waitingPlan ? (
              <Loader2 size={24} className="animate-spin text-brand" aria-hidden="true" />
            ) : (
              <MonitorSmartphone size={24} aria-hidden="true" />
            )}
          </div>
          {waitingPlan ? (
            <>
              <p className="text-sm font-medium text-ink" role="status">计划确认后开始生成</p>
              <p className="max-w-xs text-xs leading-relaxed text-muted">在中间对话里编辑或确认实现步骤，生成完成后应用会显示在这里。</p>
            </>
          ) : generating ? (
            <>
              <p className="text-sm font-medium text-ink" role="status">正在生成应用…</p>
              <p className="max-w-xs text-xs leading-relaxed text-muted">可以在左侧查看执行步骤，也可以随时停止生成。</p>
            </>
          ) : (
            <>
              <p className="text-sm font-medium text-ink" role="status">应用会显示在这里</p>
              <p className="max-w-xs text-xs leading-relaxed text-muted">
                {detail ? "生成完成后可在这里预览、查看代码和切换历史版本。" : "从中间选择一个预置项目，或描述一个想法让 AI 生成。"}
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  const isHistory = shown.id !== current?.id;

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <div
          className="scroll-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          role="group"
          aria-label="版本时间线"
        >
          <span className="shrink-0 pr-1 text-[11px] font-medium text-faint">版本</span>
          {versions.map((v) => {
            const active = v.id === shown.id;
            const isCurrent = v.id === current?.id;
            return (
              <button
                key={v.id}
                type="button"
                aria-label={`查看版本 ${v.seq}`}
                aria-pressed={active}
                title={v.summary}
                onClick={() => onSelectVersion(v.id)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition",
                  active ? "bg-ink text-white" : "text-muted hover:bg-subtle hover:text-ink",
                )}
              >
                版本 {v.seq}
                {isCurrent && (
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      active ? "bg-emerald-300" : "bg-brand",
                    )}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <PublishControl
            publication={publication}
            current={current}
            busy={busy || publishing}
            onPublish={onPublish}
            onUnpublish={onUnpublish}
          />
          <button
            type="button"
            aria-label="刷新预览"
            title="刷新预览"
            onClick={onRefreshPreview}
            className="grid size-8 place-items-center rounded-lg text-muted transition hover:bg-subtle hover:text-ink"
          >
            <RefreshCw size={14} aria-hidden="true" />
          </button>
          <div role="tablist" aria-label="显示方式" className="flex rounded-lg bg-subtle p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={!showCode}
              onClick={() => { if (showCode) onToggleCode(); }}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition",
                !showCode ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted hover:text-ink",
              )}
            >
              <Eye size={13} aria-hidden="true" />
              预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showCode}
              onClick={() => { if (!showCode) onToggleCode(); }}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition",
                showCode ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted hover:text-ink",
              )}
            >
              <Code2 size={13} aria-hidden="true" />
              代码
            </button>
          </div>
        </div>
      </div>

      {isHistory && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-warn/20 bg-warn-soft px-4 py-2 text-xs text-warn"
        >
          <History size={14} className="shrink-0" aria-hidden="true" />
          <span className="font-medium">正在查看历史版本 v{shown.seq}（只读）</span>
          <span className="min-w-0 flex-1 truncate text-warn/80" title={shown.summary}>{shown.summary}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onShowCurrent}
              className="rounded-lg border border-warn/25 bg-white/70 px-2.5 py-1 font-medium text-warn transition hover:bg-white"
            >
              回到当前版本
            </button>
            <button
              type="button"
              onClick={() => onRequestRollback(shown)}
              className="inline-flex items-center gap-1 rounded-lg bg-warn px-2.5 py-1 font-medium text-white transition hover:opacity-90"
            >
              <RotateCcw size={12} aria-hidden="true" />
              回滚到此版本
            </button>
          </div>
        </div>
      )}

      {appError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-danger/15 bg-danger-soft px-4 py-2 text-xs text-danger"
        >
          <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={appError}>应用运行出错：{appError}</span>
          <button
            type="button"
            onClick={onFixError}
            disabled={busy}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-danger px-2.5 py-1.5 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
          >
            <Wrench size={12} aria-hidden="true" />
            一键修复
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1 bg-white">
        <iframe
          ref={iframeRef}
          key={previewKey}
          title="应用预览"
          className={cn("h-full w-full bg-white text-black", showCode && "hidden")}
          sandbox="allow-scripts allow-forms allow-modals"
          srcDoc={withRuntime(shown.html)}
        />
        {showCode && (
          <div className="absolute inset-0 flex flex-col bg-[#0f172a]">
            <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2 text-xs text-slate-300">
              <span className="truncate">
                {detail?.project.title} · 版本 {shown.seq} · {formatTime(shown.created_at)}
              </span>
              <button
                type="button"
                onClick={copyCode}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 px-2.5 py-1 text-slate-200 transition hover:bg-white/10"
              >
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {copied ? "已复制" : "复制代码"}
              </button>
            </div>
            <pre className="scroll-thin min-h-0 flex-1 overflow-auto p-4 text-xs leading-relaxed text-slate-100">
              <code>{shown.html}</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
