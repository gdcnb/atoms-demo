"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Loader2, Wrench } from "lucide-react";
import type { LiveVerification } from "./types";
import type { VerificationCheck } from "@/lib/verify/spec";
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

// 把验收过程与结果摆到用户面前：不是只给一个“已验证”徽章，而是每个检查节点都有明确状态，
// 失败节点保留红色标记和失败原因，后续检查/修复期间也不会消失
export default function VerificationPanel({
  verification,
  onFixIssues,
}: {
  verification: LiveVerification;
  onFixIssues?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const checks = verification.progress.length ? verification.progress : verification.report?.checks ?? [];
  const failed = checks.filter((c) => c.status === "failed");
  const passed = checks.filter((c) => c.status === "passed");
  const running = verification.status === "running";
  const current = [...checks].reverse().find((c) => c.status === "running");
  const repairing = running && failed.length > 0 && (verification.note ?? "").startsWith("正在根据未通过");
  const partial = verification.status === "partial";

  const title = repairing
    ? `自动验收未通过 ${failed.length} 项，正在修复…`
    : running
      ? `正在自动验收${current ? `：${current.title}` : ""}${failed.length ? `（已有 ${failed.length} 项未通过）` : ""}`
      : partial
        ? `可用：已通过 ${passed.length} 项，${failed.length} 项待处理`
        : verification.status === "passed"
          ? `自动验收通过 ${passed.length} 项`
          : `自动验收未通过 ${failed.length} 项`;

  const hasFailure = failed.length > 0 && !partial;
  // 进行中、部分通过和失败时直接展开进度/原因；全部通过时折叠，避免占满对话
  const expanded = open || running || verification.status !== "passed";

  return (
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
          修复未通过项
        </button>
      )}

      {expanded && (
        <ul className="mt-1.5 flex flex-col gap-1">
          {checks.length === 0 && running && (
            <li className="text-[11px] leading-relaxed text-muted">正在打开页面并执行核心操作…</li>
          )}
          {checks.map((check) => (
            <li
              key={check.id}
              data-check-status={check.status}
              aria-current={check.status === "running" ? "step" : undefined}
              className={cn(
                "-mx-2 flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors",
                check.status === "running" && "bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-brand/15",
                check.status === "failed" && "bg-white/90 ring-1 ring-danger/25",
                check.status === "skipped" && "opacity-70",
              )}
            >
              <CheckIcon status={check.status} />
              <div className="min-w-0 flex-1">
                <div className="flex items-start gap-2">
                  <span className={cn(
                    "min-w-0 flex-1 leading-snug",
                    check.status === "failed" ? "font-medium text-danger" : check.status === "skipped" ? "text-faint" : "text-ink",
                  )}>
                    {check.title}
                    {check.status === "skipped" && check.detail ? `（${check.detail}）` : ""}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none",
                      check.status === "running" && "bg-brand-soft text-brand",
                      check.status === "passed" && "bg-brand-soft/70 text-brand",
                      check.status === "failed" && "bg-danger text-white",
                      check.status === "skipped" && "bg-subtle text-faint",
                    )}
                  >
                    {STATUS_LABEL[check.status]}
                  </span>
                </div>
                {check.status === "failed" && check.detail && (
                  <div className="mt-1 break-words text-[11px] leading-relaxed text-danger/80">{check.detail}</div>
                )}
                {check.errors?.length ? (
                  <div className="mt-0.5 break-words text-[11px] leading-relaxed text-danger/70">
                    页面报错：{check.errors.join("；")}
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
