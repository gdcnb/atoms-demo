"use client";

import { Check, CircleAlert, Loader2, ListChecks, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import type { PlanStep } from "./types";

type Props = {
  steps: PlanStep[];
  editable?: boolean;
  confirming?: boolean;
  busy?: boolean;
  onChange?: (steps: PlanStep[]) => void;
  onConfirm?: (steps: PlanStep[]) => void;
  onReplan?: () => void;
};

export default function PlanCard({ steps, editable = false, confirming = false, busy = false, onChange, onConfirm, onReplan }: Props) {
  const cleanSteps = steps.map((s) => ({ ...s, title: s.title.trim() })).filter((s) => s.title);
  const canConfirm = !busy && cleanSteps.length > 0;

  return (
    <section className="rounded-2xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]" aria-label="实现计划">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-lg bg-brand-soft text-brand" aria-hidden="true">
            <ListChecks size={15} />
          </span>
          <h3 className="text-sm font-semibold text-ink">实现计划</h3>
          {editable || confirming ? (
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${confirming ? "bg-brand-soft text-brand" : "bg-warn-soft text-warn"}`}>
              {confirming ? "正在按计划生成" : "待确认"}
            </span>
          ) : (
            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">已确认</span>
          )}
        </div>
        {editable && onReplan && (
          <button
            type="button"
            onClick={onReplan}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted transition hover:bg-subtle hover:text-ink disabled:opacity-40"
          >
            <RefreshCw size={13} aria-hidden="true" />
            重新规划
          </button>
        )}
      </header>

      {editable ? (
        <>
          <p className="mt-2 text-xs leading-relaxed text-muted">可以修改、增删步骤，确认后开始生成应用。</p>
          <ol className="mt-3 flex flex-col gap-2">
            {steps.map((step, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="mt-1.5 grid size-5 shrink-0 place-items-center rounded-full bg-subtle text-[11px] font-medium text-muted">
                  {i + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <input
                      aria-label={`步骤 ${i + 1}`}
                      value={step.title}
                      disabled={busy}
                      onChange={(e) => onChange?.(steps.map((s, idx) => (idx === i ? { ...s, title: e.target.value } : s)))}
                      className="min-w-0 flex-1 rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink outline-none transition placeholder:text-faint focus:border-brand focus:ring-2 focus:ring-brand/15"
                      placeholder="描述这一步要做什么"
                    />
                    <button
                      type="button"
                      aria-label={`删除步骤 ${i + 1}`}
                      disabled={busy || steps.length <= 1}
                      onClick={() => onChange?.(steps.filter((_, idx) => idx !== i))}
                      className="grid size-7 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger disabled:opacity-30"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                  {step.criteria && <p className="px-1 text-[11px] leading-snug text-faint">完成标准：{step.criteria}</p>}
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || steps.length >= 8}
              onClick={() => onChange?.([...steps, { title: "" }])}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-muted transition hover:border-line-strong hover:text-ink disabled:opacity-40"
            >
              <Plus size={13} aria-hidden="true" />
              添加步骤
            </button>
            <div className="flex-1" />
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => onConfirm?.(cleanSteps.slice(0, 8))}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-white transition hover:bg-brand-strong disabled:opacity-40"
            >
              <Sparkles size={14} aria-hidden="true" />
              {busy ? "处理中…" : "确认并生成"}
            </button>
          </div>
        </>
      ) : (
        <ol className="mt-3 flex flex-col gap-2">
          {cleanSteps.map((step, i) => (
            <li key={i} className="flex items-start gap-2">
              {step.status === "running" || step.status === "retrying" ? (
                <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-brand" aria-hidden="true" />
              ) : step.status === "failed" ? (
                <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" aria-label={`步骤 ${i + 1} 失败`} role="img" />
              ) : step.status === "pending" ? (
                <span className="mt-0.5 size-[15px] shrink-0 rounded-full border-[1.5px] border-line-strong" aria-hidden="true" />
              ) : (
                <Check size={15} className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />
              )}
              <div className="flex min-w-0 flex-col">
                <span className="text-sm leading-relaxed text-ink">{step.title}</span>
                {step.criteria && <span className="text-[11px] leading-snug text-faint">完成标准：{step.criteria}</span>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
