"use client";

import { useState } from "react";
import { ThoughtChain, type ThoughtChainItemType } from "@ant-design/x";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Eye,
  History,
  Loader2,
  PackageOpen,
  RotateCcw,
  Wrench,
} from "lucide-react";
import VerificationPanel from "./VerificationPanel";
import type { LiveVerification, Run, Version } from "./types";
import type { VerificationCheck } from "@/lib/verify/spec";
import { cn, formatTime, RUNNING_LABEL } from "./utils";

export function VersionCard({
  version,
  currentVersionId,
  isPublished = false,
  onView,
  onRequestRollback,
  onFixIssues,
}: {
  version: Version;
  currentVersionId?: string | null;
  isPublished?: boolean;
  onView: (id: string) => void;
  onRequestRollback: (version: Version) => void;
  onFixIssues?: () => void;
}) {
  const isCurrent = version.id === currentVersionId;
  const isRollback = version.summary.startsWith("回滚自版本");
  const passed = version.verification?.checks.filter((c) => c.status === "passed").length ?? 0;
  const waivedChecks = version.verification?.checks.filter((c) => (c.status === "failed" || c.status === "skipped") && c.waived) ?? [];
  const failedChecks = version.verification?.checks.filter((c) => !c.waived && (c.status === "failed" || (c.status === "skipped" && c.kind === "flow"))) ?? [];
  const manualState = version.verification?.manual?.state;
  const manualPending = manualState === "pending";
  const partial = version.verification?.verdict === "partial" && !manualPending;

  // 非当前版本在长对话里使用紧凑行，避免版本卡片淹没对话
  if (!isCurrent) {
    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-line bg-subtle/60 px-2.5 py-2">
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-white px-1.5 py-0.5 text-[11px] font-semibold text-muted">
          {isRollback ? <History size={11} aria-hidden="true" /> : <PackageOpen size={11} aria-hidden="true" />}
          版本 {version.seq}
        </span>
        {isPublished && (
          <span className="shrink-0 rounded-full bg-info-soft px-1.5 py-0.5 text-[10px] font-medium text-info">已发布</span>
        )}
        {version.verification?.ok && (
          <span className="shrink-0 rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">已验收</span>
        )}
        {partial && (
          <span className="shrink-0 rounded-full bg-warn-soft px-1.5 py-0.5 text-[10px] font-medium text-warn">待人工回归</span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-ink" title={version.summary}>{version.summary}</span>
        <span className="hidden shrink-0 text-[11px] text-faint sm:inline">{formatTime(version.created_at)}</span>
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={`查看 版本 ${version.seq}`}
            title={`查看版本 ${version.seq}`}
            onClick={() => onView(version.id)}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-1 text-[11px] font-medium text-ink transition hover:bg-subtle"
          >
            <Eye size={12} aria-hidden="true" />
            查看
          </button>
          <button
            type="button"
            aria-label={`回滚到版本 ${version.seq}`}
            title={`回滚到版本 ${version.seq}`}
            onClick={() => onRequestRollback(version)}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-1 text-[11px] font-medium text-muted transition hover:bg-subtle hover:text-ink"
          >
            <RotateCcw size={12} aria-hidden="true" />
            回滚
          </button>
        </span>
      </div>
    );
  }

  return (
    <div className={cn("mt-3 rounded-xl border p-3.5", partial ? "border-warn/25 bg-warn-soft/50" : "border-brand/20 bg-brand-soft/60")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 text-xs font-semibold text-brand shadow-[0_1px_2px_rgba(15,23,42,0.05)]">
          {isRollback ? <History size={13} aria-hidden="true" /> : <PackageOpen size={13} aria-hidden="true" />}
          版本 {version.seq}
        </span>
        <span className="rounded-full bg-brand px-2 py-0.5 text-[11px] font-medium text-white">当前</span>
        {isPublished && (
          <span className="rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-medium text-info">已发布</span>
        )}
        {manualPending && (
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-brand">
            人工验证中
          </span>
        )}
        {version.verification?.ok && (
          <span
            className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-brand"
            title={version.verification.checks.filter((c) => c.status === "passed").map((c) => c.title).join("、")}
          >
            {manualState === "confirmed" ? `人工验证通过，人工关闭 ${waivedChecks.length} 项` : `已通过 ${passed} 项自动验收${waivedChecks.length ? `，人工确认 ${waivedChecks.length} 项` : ""}`}
          </span>
        )}
        {partial && (
          <span
            className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-warn"
            title={failedChecks.map((c) => c.title).join("、") + (waivedChecks.length ? `（已人工确认：${waivedChecks.map((c) => c.title).join("、")}）` : "")}
          >
            可用 · 已通过 {passed + waivedChecks.length} 项，{failedChecks.length} 项待人工确认
          </span>
        )}
        <span className="text-[11px] text-faint">{formatTime(version.created_at)}</span>
      </div>
      <p className="mt-2 text-sm font-medium leading-snug text-ink">{version.summary}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted">应用数据保留，查看或回滚版本不会丢失已保存的数据。</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onView(version.id)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-ink transition hover:bg-subtle"
        >
          <Eye size={13} aria-hidden="true" />
          查看此版本
        </button>
        {partial && onFixIssues && (
          <button
            type="button"
            onClick={onFixIssues}
            className="inline-flex items-center gap-1.5 rounded-lg bg-warn px-2.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
          >
            <Wrench size={13} aria-hidden="true" />
            继续修改
          </button>
        )}
      </div>
    </div>
  );
}

type RunBlockProps = {
  run: Run;
  version?: Version;
  live?: { chars: number };
  currentVersionId?: string | null;
  publishedVersionId?: string | null;
  onViewVersion: (id: string) => void;
  onRequestRollback: (version: Version) => void;
  onRetry?: () => void;
  retrying?: boolean;
  verification?: LiveVerification | null;
  onFixIssues?: () => void;
  onWaiveCheck?: (check: VerificationCheck) => void;
  onManualVerify?: () => void;
  onStartManualVerify?: () => void;
  onManualSave?: () => void;
  manualSavingRun?: boolean;
  waivingCheckId?: string | null;
  onStop?: () => void;
};

export default function RunBlock({
  run,
  version,
  live,
  currentVersionId,
  publishedVersionId,
  onViewVersion,
  onRequestRollback,
  onRetry,
  retrying = false,
  verification,
  onFixIssues,
  onWaiveCheck,
  onManualVerify,
  onStartManualVerify,
  onManualSave,
  manualSavingRun,
  waivingCheckId,
  onStop,
}: RunBlockProps) {
  const [open, setOpen] = useState(true);
  const running = run.status === "running";
  const failed = run.status === "failed";
  const canceled = failed && run.error === "已停止生成";
  const steps = run.steps ?? [];

  // 步骤状态渲染：有显式状态（generate 的计划步骤）按状态渲染；
  // 无状态的历史文本步骤（modify/fix 旧数据）按位置推断，保持原有行为
  const chainItems: ThoughtChainItemType[] = steps.map((step, i) => {
    const isLast = i === steps.length - 1;
    const explicit = step.status;
    let status: ThoughtChainItemType["status"] | undefined;
    if (running) {
      if (explicit === "running" || explicit === "retrying") status = "loading";
      else if (explicit === "success") status = "success";
      else if (explicit === "failed") status = "error";
      else if (explicit === "pending") status = undefined;
      else status = isLast ? "loading" : "success";
    } else if (failed) {
      if (explicit === "failed") status = canceled ? "abort" : "error";
      else if (explicit === "success") status = "success";
      else if (explicit === "running" || explicit === "retrying") status = canceled ? "abort" : "error";
      else status = isLast ? (canceled ? "abort" : "error") : "success";
    } else {
      status = explicit === "failed" ? "error" : "success";
    }
    const description = status === "loading"
      ? explicit === "retrying"
        ? "正在重试该步骤"
        : live && live.chars > 0
          ? `已接收 ${live.chars} 字符`
          : step.criteria
            ? `完成标准：${step.criteria}`
            : undefined
      : step.criteria
        ? `完成标准：${step.criteria}`
        : undefined;
    return {
      key: `${run.id}-${i}`,
      title: step.title,
      status,
      blink: running && status === "loading",
      description,
    };
  });

  const shownVerification: LiveVerification | null = verification ?? (run.verification ? {
    status: run.verification.verdict === "passed" ? "passed" : run.verification.verdict === "partial" ? "partial" : "failed",
    progress: run.verification.checks,
    report: run.verification,
  } : null);

  return (
    <div
      className={cn(
        "rounded-2xl border bg-panel p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]",
        running ? "border-brand/30" : failed ? "border-danger/20" : "border-line",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left text-sm font-medium text-ink"
        >
          {running ? (
            <Loader2 size={15} className="shrink-0 animate-spin text-brand" aria-hidden="true" />
          ) : failed ? (
            <CircleAlert size={15} className="shrink-0 text-danger" aria-hidden="true" />
          ) : (
            <CheckCircle2 size={15} className="shrink-0 text-brand" aria-hidden="true" />
          )}
          <span className="truncate">
            {running ? RUNNING_LABEL[run.kind] : failed ? (canceled ? "已停止生成" : "生成失败") : "执行过程"}
          </span>
          {steps.length > 0 && <span className="shrink-0 text-xs font-normal text-faint">{steps.length} 步</span>}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {running && onStartManualVerify && (
            <button
              type="button"
              onClick={onStartManualVerify}
              data-manual-verify="1"
              data-manual-verify-card="1"
              aria-label="切换到人工验证"
              title="停止自动验收并保存为人工验证版本，由你手动走查"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-brand/25 bg-white px-2 py-1 text-[11px] font-medium text-brand transition hover:bg-brand-soft"
            >
              人工验证
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? "收起执行过程" : "展开执行过程"}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg px-1.5 py-1 text-xs text-faint transition hover:bg-subtle hover:text-ink"
          >
            {open ? "收起" : "展开"}
            {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="mt-2 min-w-0" aria-live={running ? "polite" : undefined}>
          {chainItems.length > 0 ? (
            <ThoughtChain items={chainItems} line="solid" className="thought-chain" styles={{ root: { padding: 0 } }} />
          ) : (
            <p className="px-1 py-2 text-xs text-muted">正在准备…</p>
          )}
        </div>
      )}

      {shownVerification && (
        <VerificationPanel
          verification={shownVerification}
          onFixIssues={shownVerification.status !== "passed" ? onFixIssues : undefined}
          onWaiveCheck={onWaiveCheck}
          onManualVerify={onManualVerify}
          waivingId={waivingCheckId}
          onStop={running ? onStop : undefined}
        />
      )}

      {failed && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2.5 text-sm text-danger"
        >
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              {canceled ? "已停止生成，当前版本保持不变" : run.error || "生成失败"}
            </div>
            <div className="mt-0.5 text-xs text-danger/80">
              {canceled ? "已完成的步骤已保留，可以再次发送需求。" : "本次未生成新版本，当前版本不受影响。"}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {onManualSave && (
              <button
                type="button"
                onClick={onManualSave}
                disabled={manualSavingRun}
                data-manual-save={run.id}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/25 bg-white px-2.5 py-1.5 text-xs font-medium text-brand transition hover:bg-brand-soft disabled:opacity-40"
              >
                {manualSavingRun ? "保存中…" : "人工验证并保存"}
              </button>
            )}
            {onRetry && !canceled && (
              <button
                type="button"
                onClick={onRetry}
                disabled={retrying}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-danger/20 bg-white px-2.5 py-1.5 text-xs font-medium text-danger transition hover:bg-danger-soft disabled:opacity-40"
              >
                <RotateCcw size={12} aria-hidden="true" />
                {retrying ? "重试中…" : "重试"}
              </button>
            )}
          </div>
        </div>
      )}

      {version && run.status === "succeeded" && (
        <VersionCard
          version={version}
          currentVersionId={currentVersionId}
          isPublished={version.id === publishedVersionId}
          onView={onViewVersion}
          onRequestRollback={onRequestRollback}
          onFixIssues={onFixIssues}
        />
      )}
    </div>
  );
}
