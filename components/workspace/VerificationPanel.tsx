"use client";

import { useCallback, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Eye, Loader2, Wrench } from "lucide-react";
import type { LiveVerification } from "./types";
import type { VerificationCheck } from "@/lib/verify/spec";
import { FailureSnapshotDialog, SnapshotThumb, humanizeLegacyText, summarizeFailure } from "./CheckVisual";
import { cn } from "./utils";

function CheckIcon({ status }: { status: VerificationCheck["status"] }) {
  if (status === "passed") return <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />;
  if (status === "failed") return <CircleAlert size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />;
  if (status === "skipped") return <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-line-strong" aria-hidden="true" />;
  return <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin text-brand" aria-hidden="true" />;
}

const STATUS_LABEL: Record<VerificationCheck["status"], string> = {
  running: "检查中",
  passed: "通过",
  failed: "未通过",
  skipped: "跳过",
};

const ISSUE_KIND_LABEL: Record<NonNullable<VerificationCheck["issueKind"]>, string> = {
  usability: "页面不可用",
  app: "疑似应用问题",
  flow: "疑似验收流程/定位问题",
  flaky: "可能不稳定",
  risk: "稳定性风险",
  infra: "自动验证未完成",
};

// 把验收过程与结果摆到用户面前：不是只给一个“已验证”徽章，而是每个检查节点都有明确状态，
// 失败节点保留红色标记和失败原因，后续检查/修复期间也不会消失
export default function VerificationPanel({
  verification,
  onFixIssues,
  onWaiveCheck,
  onManualVerify,
  onStartManualVerify,
  waivingId,
  onStop,
}: {
  verification: LiveVerification;
  onFixIssues?: () => void;
  onWaiveCheck?: (check: VerificationCheck) => void;
  onManualVerify?: () => void;
  onStartManualVerify?: () => void;
  waivingId?: string | null;
  onStop?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [snapshotCheckId, setSnapshotCheckId] = useState<string | null>(null);
  const closeSnapshot = useCallback(() => setSnapshotCheckId(null), []);
  const checks = verification.progress.length ? verification.progress : verification.report?.checks ?? [];
  const snapshotCheck = snapshotCheckId ? checks.find((c) => c.id === snapshotCheckId) ?? null : null;
  const allFailed = checks.filter((c) => c.status === "failed");
  const waived = checks.filter((c) => (c.status === "failed" || c.status === "skipped") && c.waived);
  const failed = allFailed.filter((c) => !c.waived);
  const blocked = checks.filter((c) => c.status === "skipped" && c.blockedBy && !c.waived);
  const passed = checks.filter((c) => c.status === "passed");
  const running = verification.status === "running";
  const current = [...checks].reverse().find((c) => c.status === "running");
  const repairing = running && failed.length > 0 && (verification.note ?? "").includes("修复");
  const partial = verification.status === "partial" && (failed.length > 0 || blocked.length > 0);
  const clearedByWaiver = !running && failed.length === 0 && waived.length > 0;
  const manualState = verification.report?.manual?.state;

  const title = manualState === "pending"
    ? `人工验证中：自动验收未完成${failed.length + blocked.length ? `（${failed.length + blocked.length} 项未通过/未执行）` : ""}`
    : manualState === "confirmed"
      ? `人工验证通过（人工关闭 ${waived.length} 项）`
      : repairing
        ? `页面不可用，正在尝试自动修复（${failed.length} 项未通过）…`
        : running
          ? `正在自动验收${current ? `：${current.title}` : ""}${failed.length ? `（已有 ${failed.length} 项发现问题${blocked.length ? `，${blocked.length} 项未执行` : ""}）` : blocked.length ? `（${blocked.length} 项未执行）` : ""}`
          : clearedByWaiver
            ? `已通过（人工确认关闭 ${waived.length} 项）`
            : partial
              ? `可用：已通过 ${passed.length} 项，${failed.length + blocked.length} 项待人工回归确认${blocked.length ? `（${blocked.length} 项未执行）` : ""}${waived.length ? `（已人工关闭 ${waived.length} 项）` : ""}`
              : verification.status === "passed"
                ? `自动验收通过 ${passed.length} 项${waived.length ? `，人工关闭 ${waived.length} 项` : ""}`
                : `自动验收发现 ${failed.length + blocked.length} 项待人工回归${blocked.length ? `（${blocked.length} 项未执行）` : ""}${waived.length ? `（已人工关闭 ${waived.length} 项）` : ""}`;

  const hasFailure = failed.length > 0 && !partial;
  // 进行中、部分通过和失败时直接展开进度/原因；全部通过时折叠，避免占满对话
  const expanded = open || running || verification.status !== "passed" || waived.length > 0;

  return (
    <>
    <div
      className={cn(
        "mt-2.5 rounded-xl border px-3 py-2 text-xs",
        partial ? "border-warn/25 bg-warn-soft/50" : hasFailure ? "border-danger/20 bg-danger-soft/50" : "border-line bg-subtle/50",
      )}
      role="status"
      aria-label="自动验收"
    >
      <div className="flex items-center gap-2">
        {running ? (
          <Loader2 size={14} className="shrink-0 animate-spin text-brand" aria-hidden="true" />
        ) : verification.status === "passed" ? (
          <CheckCircle2 size={14} className="shrink-0 text-brand" aria-hidden="true" />
        ) : (
          <CircleAlert size={14} className={cn("shrink-0", partial ? "text-warn" : "text-danger")} aria-hidden="true" />
        )}
        <span className={cn("min-w-0 flex-1 font-medium", partial ? "text-warn" : hasFailure ? "text-danger" : "text-ink")}>
          {title}
        </span>
        {running && onStartManualVerify && (
          <button
            type="button"
            onClick={onStartManualVerify}
            data-manual-verify="1"
            aria-label="切换到人工验证"
            className="shrink-0 rounded-md border border-brand/20 bg-white px-1.5 py-0.5 text-[11px] font-medium text-brand transition hover:bg-brand-soft"
          >
            人工验证
          </button>
        )}
        {running && onStop && (
          <button
            type="button"
            onClick={onStop}
            data-stop-verification="1"
            aria-label="终止自动验收"
            className="shrink-0 rounded-md border border-danger/20 bg-white px-1.5 py-0.5 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
          >
            终止验收
          </button>
        )}
        {!running && checks.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? "收起验收检查项" : "查看验收检查项"}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted transition hover:bg-white hover:text-ink"
          >
            {expanded ? "收起" : "检查项"}
            {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
          </button>
        )}
      </div>

      {verification.note && (
        <p className={cn(
          "mt-1 text-[11px] leading-relaxed",
          partial ? "text-warn/80" : hasFailure ? "text-danger/80" : "text-muted",
        )}>
          {verification.note}
        </p>
      )}

      {!running && failed.length > 0 && (
        <p className="mt-1.5 rounded-lg border border-warn/20 bg-warn-soft/60 px-2 py-1.5 text-[11px] leading-relaxed text-warn">
          自动验证仅作为辅助，可能存在误判。新版本已经保存，请手动走查页面：确认正常后关闭该项，发现问题可继续修改。
        </p>
      )}

      {!running && failed.length > 0 && onFixIssues && (
        <button
          type="button"
          onClick={onFixIssues}
          className={cn(
            "mt-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition",
            partial ? "bg-warn text-white hover:opacity-90" : "bg-danger text-white hover:opacity-90",
          )}
        >
          <Wrench size={11} aria-hidden="true" />
          发现问题，继续修改
        </button>
      )}

      {expanded && (
        <ul className="mt-1.5 flex flex-col gap-1">
          {checks.length === 0 && running && (
            <li className="text-[11px] leading-relaxed text-muted">正在打开页面并执行核心操作…</li>
          )}
          {checks.map((check) => {
            const isWaived = (check.status === "failed" || check.status === "skipped") && Boolean(check.waived);
            const visual = check.status === "failed" ? check.visual : undefined;
            const summary = visual ? summarizeFailure(check, visual) : null;
            const legacyDetail = visual && check.detail ? humanizeLegacyText(check.detail, visual) : check.detail;
            return (
              <li
                key={check.id}
                data-check-status={check.status}
                data-waived={isWaived ? "true" : undefined}
                data-blocked-by={check.blockedBy ?? undefined}
                aria-current={check.status === "running" ? "step" : undefined}
                className={cn(
                  "-mx-2 flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors",
                  check.status === "running" && "bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-brand/15",
                  check.status === "failed" && !isWaived && "bg-white/90 ring-1 ring-danger/25",
                  isWaived && "bg-white/50 ring-1 ring-warn/20",
                  check.status === "skipped" && "opacity-70",
                )}
              >
                <CheckIcon status={check.status} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-2">
                    <span className={cn(
                      "min-w-0 flex-1 leading-snug",
                      check.status === "failed" && !isWaived ? "font-medium text-danger" : isWaived ? "text-muted" : check.status === "skipped" ? "text-faint" : "text-ink",
                    )}>
                      {check.title}
                      {check.status === "skipped" && check.detail ? `（${check.detail}）` : ""}
                    </span>
                    {check.historical && (
                      <span
                        title="修改前的版本就已经未通过，不是这次修改引入的"
                        className="shrink-0 rounded-full bg-subtle px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted"
                      >
                        历史遗留
                      </span>
                    )}
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none",
                        check.status === "running" && "bg-brand-soft text-brand",
                        check.status === "passed" && "bg-brand-soft/70 text-brand",
                        check.status === "failed" && !isWaived && "bg-danger text-white",
                        isWaived && "bg-warn-soft text-warn",
                        check.status === "skipped" && "bg-subtle text-faint",
                      )}
                    >
                      {isWaived
                        ? "人工关闭"
                        : check.status === "skipped" && check.blockedBy
                          ? "未执行"
                          : check.status === "passed" && check.recovery?.applied
                            ? "已自动恢复"
                            : check.status === "passed" && check.flaky
                              ? "偶发通过"
                              : STATUS_LABEL[check.status]}
                    </span>
                  </div>
                  {check.status === "failed" && !isWaived && check.issueKind && (
                    <div className="mt-1 text-[10px] leading-none text-muted" title="自动验证给出的辅助分类，请以人工走查结果为准">
                      自动归类：{ISSUE_KIND_LABEL[check.issueKind]}
                      {check.flaky ? "（重跑结果不一致）" : ""}
                    </div>
                  )}
                  {check.status === "failed" && !isWaived && visual && summary ? (
                    <>
                      <SnapshotThumb check={check} visual={visual} onOpen={() => setSnapshotCheckId(check.id)} />
                      <div className="mt-1.5 space-y-0.5 text-[11px] leading-relaxed">
                        {summary.expected ? (
                          <div className="break-words">
                            <span className="text-muted">期望：</span>
                            <span className="font-medium text-ink">{summary.expected}</span>
                          </div>
                        ) : null}
                        <div className="break-words">
                          <span className="text-muted">页面实际：</span>
                          <span className="text-danger/85">{summary.actual}</span>
                        </div>
                      </div>
                      {summary.legend.length > 1 ? (
                        <ul className="mt-1.5 flex flex-col gap-1 text-[11px] leading-relaxed text-muted">
                          {summary.legend.map((item) => (
                            <li key={item.index} className="flex items-start gap-1.5">
                              <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-danger text-[10px] font-bold leading-none text-white">
                                {item.index}
                              </span>
                              <span className="min-w-0 break-words">
                                {item.step ? `第 ${item.step} 步：` : ""}{item.label}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : null}
                  {check.status === "failed" && check.detail && !(isWaived && visual) && (visual && !isWaived ? (
                    <details className="mt-1.5 text-[11px] leading-relaxed text-muted">
                      <summary className="cursor-pointer select-none transition hover:text-ink">诊断详情</summary>
                      <div className="mt-1 whitespace-pre-wrap break-words rounded-md bg-subtle/70 px-2 py-1.5">
                        {legacyDetail}
                      </div>
                      {check.errors?.length ? (
                        <div className="mt-1 whitespace-pre-wrap break-words text-danger/70">
                          页面报错：{check.errors.join("；")}
                        </div>
                      ) : null}
                    </details>
                  ) : (
                    <div className={cn(
                      "mt-1 break-words text-[11px] leading-relaxed",
                      isWaived ? "text-muted/80" : "text-danger/80",
                    )}>
                      {legacyDetail}
                    </div>
                  ))}
                  {check.errors?.length && !(check.status === "failed" && check.detail && visual && !isWaived) ? (
                    <div className="mt-0.5 break-words text-[11px] leading-relaxed text-danger/70">
                      页面报错：{check.errors.join("；")}
                    </div>
                  ) : null}
                  {check.status === "failed" && visual && (
                    <button
                      type="button"
                      onClick={() => setSnapshotCheckId(check.id)}
                      className={cn(
                        "mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition",
                        isWaived ? "text-muted hover:bg-subtle hover:text-ink" : "text-danger hover:bg-white",
                      )}
                    >
                      <Eye size={11} aria-hidden="true" />
                      查看问题现场
                    </button>
                  )}
                  {!running && check.status === "failed" && !isWaived && (onManualVerify || onWaiveCheck) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {onManualVerify && (
                        <button
                          type="button"
                          onClick={onManualVerify}
                          className="rounded-md border border-line bg-white px-2 py-1 text-[11px] font-medium text-ink transition hover:bg-subtle"
                        >
                          手动验证
                        </button>
                      )}
                      {onWaiveCheck && (
                        <button
                          type="button"
                          disabled={waivingId === check.id}
                          onClick={() => onWaiveCheck(check)}
                          className="rounded-md border border-warn/25 bg-white px-2 py-1 text-[11px] font-medium text-warn transition hover:bg-warn-soft disabled:opacity-40"
                        >
                          {waivingId === check.id ? "关闭中…" : "确认没问题，关闭此项"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
    {snapshotCheck?.visual && snapshotCheck.status === "failed" ? (
      <FailureSnapshotDialog
        check={snapshotCheck}
        visual={snapshotCheck.visual}
        onClose={closeSnapshot}
        onManualVerify={onManualVerify}
        onWaiveCheck={onWaiveCheck}
        waiving={waivingId === snapshotCheck.id}
        waived={snapshotCheck.waived}
      />
    ) : null}
    </>
  );
}
