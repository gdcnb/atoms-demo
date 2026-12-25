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
import VersionSwitcher from "./VersionSwitcher";
import type { LiveVerification, ProjectDetail, Publication, Version } from "./types";
import type { VerificationCheck, VerificationReport } from "@/lib/verify/spec";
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
  verifying?: LiveVerification | null;
  onFixIssues?: (report?: VerificationReport | null) => void;
  onWaiveCheck?: (check: VerificationCheck) => void;
  onConfirmAllIssues?: () => void;
  waivingCheckId?: string | null;
  onStopVerification?: () => void;
  onStartManualVerify?: () => void;
  onConfirmManual?: () => void;
  confirmingManual?: boolean;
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
  verifying,
  onFixIssues,
  onWaiveCheck,
  onConfirmAllIssues,
  waivingCheckId,
  onStopVerification,
  onStartManualVerify,
  onConfirmManual,
  confirmingManual,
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
    const verifyingNow = verifying?.status === "running";
    const waitingPlan = detail && busy && activeKind === "plan" && !verifyingNow;
    const generating = detail && busy && !waitingPlan;
    const currentCheck = verifying ? [...verifying.progress].reverse().find((c) => c.status === "running") : undefined;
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
          {verifyingNow ? (
            <>
              <p className="text-sm font-medium text-ink" role="status">
                正在自动验收{currentCheck ? `：${currentCheck.title}` : "生成结果"}
              </p>
              <p className="max-w-xs text-xs leading-relaxed text-muted">自动验证只作为辅助：页面能打开就会保存新版本，发现的问题会留给人工走查，不会阻断版本生成。</p>
            </>
          ) : waitingPlan ? (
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
        <VersionSwitcher
          versions={versions}
          shown={shown}
          current={current}
          publishedVersionId={publication?.version_id ?? null}
          onSelect={onSelectVersion}
        />

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <PublishControl
            key={current?.id ?? "none"}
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

      {current?.verification?.manual?.state === "pending"
        && shown?.id === current.id
        && verifying?.status !== "running"
        && (() => {
          const pendingChecks = current.verification!.checks.filter((c) => !c.waived && (c.status === "failed" || (c.status === "skipped" && c.kind === "flow")));
          return (
            <div
              role="status"
              data-manual-pending="1"
              className="flex flex-wrap items-center gap-2 border-b border-brand/20 bg-brand-soft px-4 py-2 text-xs text-brand"
            >
              <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
              <span className="min-w-[200px] flex-1">
                此版本已保存为「人工验证中」：自动验收尚未完成{pendingChecks.length ? `（有 ${pendingChecks.length} 项未通过/未执行）` : ""}。请手动走查页面，确认正常后完成验收；发现问题可直接在对话里继续修改。
              </span>
              {onConfirmManual && (
                <button
                  type="button"
                  onClick={onConfirmManual}
                  disabled={confirmingManual}
                  data-confirm-manual="1"
                  className="shrink-0 rounded-lg bg-brand px-2.5 py-1 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                >
                  {confirmingManual ? "确认中…" : "确认正常"}
                </button>
              )}
            </div>
          );
        })()}

      {current?.verification?.verdict === "partial"
        && current.verification.manual?.state !== "pending"
        && shown?.id === current.id
        && verifying?.status !== "running"
        && (() => {
          const pendingChecks = current.verification!.checks.filter((c) => !c.waived && (c.status === "failed" || (c.status === "skipped" && c.kind === "flow")));
          const waivedCount = current.verification!.checks.filter((c) => (c.status === "failed" || c.status === "skipped") && c.waived).length;
          return (
            <div
              role="status"
              data-manual-regression="1"
              className="border-b border-warn/20 bg-warn-soft px-4 py-2.5 text-xs text-warn"
            >
              <div className="flex flex-wrap items-start gap-2">
                <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-[200px] flex-1 leading-relaxed" data-manual-regression-text="1">
                  <div>
                    当前版本已保存，自动验证发现 <span className="font-semibold">{pendingChecks.length}</span> 项待人工回归确认{waivedCount ? `（另有 ${waivedCount} 项已人工确认）` : ""}。自动验证只作为辅助，请手动走查页面；确认正常后关闭对应项，发现问题可继续修改。
                  </div>
                </div>
                {(onConfirmAllIssues || onFixIssues) && (
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {onConfirmAllIssues && pendingChecks.length > 0 && (
                      <button
                        type="button"
                        onClick={onConfirmAllIssues}
                        disabled={waivingCheckId === "__all__"}
                        data-confirm-all-issues="1"
                        className="shrink-0 rounded-lg bg-brand px-2.5 py-1 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                      >
                        {waivingCheckId === "__all__" ? "确认中…" : "确认全部正常"}
                      </button>
                    )}
                    {onFixIssues && (
                      <button
                        type="button"
                        onClick={() => onFixIssues(current.verification)}
                        className="shrink-0 rounded-lg border border-warn/30 bg-white/80 px-2 py-1 font-medium text-warn transition hover:bg-white"
                      >
                        发现问题，继续修改
                      </button>
                    )}
                  </div>
                )}
              </div>
              {onWaiveCheck && pendingChecks.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-warn/15 pt-2 pl-6">
                  <span className="shrink-0 text-[11px] text-warn/80">逐项确认：</span>
                  {pendingChecks.slice(0, 8).map((check) => (
                    <button
                      key={check.id}
                      type="button"
                      disabled={waivingCheckId === check.id || waivingCheckId === "__all__"}
                      onClick={() => onWaiveCheck(check)}
                      className="inline-flex max-w-full shrink-0 items-center rounded-lg border border-warn/30 bg-white/80 px-2 py-1 text-left font-medium leading-snug text-warn break-words transition hover:bg-white disabled:opacity-40"
                    >
                      {waivingCheckId === check.id ? "关闭中…" : `确认「${check.title}」没问题`}
                    </button>
                  ))}
                  {pendingChecks.length > 8 && (
                    <span className="shrink-0 text-[11px] text-warn/80">还有 {pendingChecks.length - 8} 项，可在下方检查项中确认</span>
                  )}
                </div>
              )}
            </div>
          );
        })()}

      {verifying?.status === "running" && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-brand/15 bg-brand-soft px-4 py-2 text-xs text-brand"
        >
          <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            正在自动验收新版本{[...verifying.progress].reverse().find((c) => c.status === "running")?.title
              ? `：${[...verifying.progress].reverse().find((c) => c.status === "running")?.title}`
              : "…"}。自动验证只作为辅助，完成后会保存新版本并标出待人工回归项。
          </span>
          {onStartManualVerify && (
            <button
              type="button"
              onClick={onStartManualVerify}
              data-manual-verify="1"
              aria-label="切换到人工验证"
              className="shrink-0 rounded-lg border border-brand/20 bg-white px-2 py-1 font-medium text-brand transition hover:bg-brand-soft"
            >
              人工验证
            </button>
          )}
          {onStopVerification && (
            <button
              type="button"
              onClick={onStopVerification}
              data-stop-verification="1"
              aria-label="终止自动验收"
              className="shrink-0 rounded-lg border border-brand/20 bg-white px-2 py-1 font-medium text-danger transition hover:bg-danger-soft"
            >
              终止验收
            </button>
          )}
        </div>
      )}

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
