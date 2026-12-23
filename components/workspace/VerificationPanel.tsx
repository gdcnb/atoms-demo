"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Loader2 } from "lucide-react";
import type { LiveVerification } from "./types";
import type { VerificationCheck } from "@/lib/verify/spec";
import { cn } from "./utils";

function CheckIcon({ status }: { status: VerificationCheck["status"] }) {
  if (status === "passed") return <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-brand" aria-label="通过" />;
  if (status === "failed") return <CircleAlert size={13} className="mt-0.5 shrink-0 text-danger" aria-label="未通过" />;
  if (status === "skipped") return <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-line-strong" aria-label="跳过" />;
  return <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-brand" aria-label="检查中" />;
}

// 把验收过程与结果摆到用户面前：不是只给一个“已验证”徽章，而是能看见检查了哪些行为
export default function VerificationPanel({ verification }: { verification: LiveVerification }) {
  const [open, setOpen] = useState(false);
  const checks = verification.progress.length ? verification.progress : verification.report?.checks ?? [];
  const failed = checks.filter((c) => c.status === "failed");
  const passed = checks.filter((c) => c.status === "passed");
  const running = verification.status === "running";
  const current = [...checks].reverse().find((c) => c.status === "running");

  const title = running
    ? `正在自动验收${current ? `：${current.title}` : ""}`
    : verification.status === "passed"
      ? `自动验收通过 ${passed.length} 项`
      : `自动验收未通过 ${failed.length} 项`;

  // 进行中和失败时直接展开进度/原因；全部通过时折叠，避免占满对话
  const expanded = open || running || verification.status === "failed";

  return (
    <div
      className={cn(
        "mt-2.5 rounded-xl border px-3 py-2 text-xs",
        verification.status === "failed"
          ? "border-danger/15 bg-danger-soft/60"
          : "border-line bg-subtle/50",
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
          <CircleAlert size={14} className="shrink-0 text-danger" aria-hidden="true" />
        )}
        <span className={cn("min-w-0 flex-1 font-medium", verification.status === "failed" ? "text-danger" : "text-ink")}>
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
          verification.status === "failed" ? "text-danger/80" : "text-muted",
        )}>
          {verification.note}
        </p>
      )}

      {expanded && (
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {checks.length === 0 && running && (
            <li className="text-[11px] leading-relaxed text-muted">正在打开页面并执行核心操作…</li>
          )}
          {checks.map((check) => (
            <li key={check.id} className="flex items-start gap-1.5">
              <CheckIcon status={check.status} />
              <div className="min-w-0 flex-1">
                <div className={cn(
                  "leading-snug",
                  check.status === "failed" ? "text-danger" : check.status === "skipped" ? "text-faint" : "text-ink",
                )}>
                  {check.title}
                  {check.status === "skipped" && check.detail ? `（${check.detail}）` : ""}
                </div>
                {check.status === "failed" && check.detail && (
                  <div className="mt-0.5 break-words text-[11px] leading-relaxed text-danger/80">{check.detail}</div>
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
