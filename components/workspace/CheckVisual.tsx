"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, X } from "lucide-react";
import { buildSnapshotDocument, type CheckVisual, type VerificationCheck } from "@/lib/verify/spec";
import { cn } from "./utils";

export type FailureSummary = {
  expected?: string;
  actual: string;
  legend: { index: number; step?: number; label: string; kind: string }[];
};

function elementNameFromSnapshot(el: Element): string {
  const tag = el.tagName;
  const role = (el.getAttribute("role") || "").toLowerCase();
  const clsId = `${el.getAttribute("class") || ""} ${el.id || ""}`.toLowerCase();
  const aria = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
  if (/(^|\s)(mask|modal|dialog|overlay|popup|drawer|toast)(\s|$)/.test(clsId.replace(/[-_]/g, " ")) || role === "dialog") {
    const heading = el.querySelector("h1,h2,h3,h4,h5,h6,[role=heading],.title,.modal-title");
    const text = (heading?.textContent || aria).trim();
    return text ? `「${text.slice(0, 20)}」弹窗` : "弹窗";
  }
  if (tag === "BUTTON" || role === "button") {
    const text = (el.textContent || aria).trim();
    return text ? `「${text.slice(0, 18)}」按钮` : "按钮";
  }
  if (tag === "A" || role === "link") {
    const text = (el.textContent || aria).trim();
    return text ? `「${text.slice(0, 18)}」链接` : "链接";
  }
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    const text = aria || el.getAttribute("placeholder") || "";
    return text ? `「${text.slice(0, 18)}」输入框` : "输入框";
  }
  if (tag === "CANVAS") return "画布";
  return "";
}

// 旧报告里可能还保存着「#mask」这类程序定位符：用同一份快照把选择器换成页面上的自然名称
export function humanizeLegacyText(text: string, visual: CheckVisual): string {
  if (!text || !/#[A-Za-z]|\.[A-Za-z]/.test(text)) return text;
  let doc: Document | null = null;
  try {
    if (typeof DOMParser !== "undefined") doc = new DOMParser().parseFromString(visual.html, "text/html");
  } catch {}
  const resolve = (token: string): string => {
    if (!doc) return "";
    let el: Element | null = null;
    try { el = doc.querySelector(token); } catch {}
    if (!el) return "";
    return elementNameFromSnapshot(el);
  };
  let out = text.replace(/「((?:#|\.)[A-Za-z][^」]*)」/g, (_whole, inner: string) => {
    const name = resolve(inner.trim());
    return name || "「页面上的内容」";
  });
  out = out.replace(/#[A-Za-z][\w-]*|\.[A-Za-z][\w-]*/g, (token) => {
    const name = resolve(token);
    return name ? name.replace(/^「|」$/g, "") : "页面内容";
  });
  return out;
}

// 把失败 detail 的第一条期望动作和快照标注转成用户能一眼看懂的“期望 / 页面实际”短句
export function summarizeFailure(check: VerificationCheck, visual: CheckVisual): FailureSummary {
  const detail = humanizeLegacyText(check.detail ?? "", visual);
  const expectedMatch = detail.match(/第\s*\d+\s*步「(.+?)」未通过/);
  const reasonMatch = detail.match(/未通过：([^（；]+)/);
  const legend = visual.highlights.map((h, i) => ({
    index: i + 1,
    ...(h.step ? { step: h.step } : {}),
    label: humanizeLegacyText(h.label || (h.kind === "page" ? "页面当前状态" : "问题位置"), visual),
    kind: h.kind,
  }));
  const first = legend[0];
  let actual = "";
  if (first && /^(页面相近|页面未出现|未找到|未在该)/.test(first.label)) actual = first.label;
  else if (reasonMatch?.[1]?.trim()) actual = reasonMatch[1].trim();
  else if (first?.label) actual = first.label;
  else if (check.kind === "generic") actual = detail.split(/[（(]/)[0] || "页面状态未达预期";
  else actual = "页面没有达到预期";
  if (check.code === "verifier" && !actual.includes("疑似验收器定位误判")) {
    actual = `疑似验收器定位误判：${actual}`;
  }
  return {
    ...(expectedMatch?.[1] ? { expected: expectedMatch[1] } : {}),
    actual: actual.length > 96 ? `${actual.slice(0, 96)}…` : actual,
    legend,
  };
}

// 静态沙箱渲染失败现场快照：sandbox="" 不执行任何脚本，外部按钮层负责打开大图
export function SnapshotFrame({ visual, title, className }: { visual: CheckVisual; title: string; className?: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const doc = useMemo(() => buildSnapshotDocument(visual), [visual]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const resize = () => {
      const width = el.clientWidth;
      if (width > 0) setScale(width / visual.width);
    };
    resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(el);
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [visual.width]);

  const pageHighlights = visual.highlights
    .map((h, i) => ({ h, index: i + 1 }))
    .filter(({ h }) => h.kind === "page");
  const hasLocatedHighlight = visual.highlights.some((h) => h.kind !== "page");

  return (
    <div
      ref={wrapRef}
      className={cn("relative w-full overflow-hidden bg-white", className)}
      style={{ aspectRatio: `${visual.width} / ${visual.height}` }}
    >
      {scale > 0 && doc ? (
        <iframe
          title={title}
          sandbox=""
          srcDoc={doc}
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 border-0 bg-white"
          style={{ width: visual.width, height: visual.height, transform: `scale(${scale})`, transformOrigin: "top left" }}
        />
      ) : null}
      {pageHighlights.map(({ index }) => (
        <div
          key={index}
          data-snapshot-page-highlight={index}
          className={cn(
            "pointer-events-none absolute",
            hasLocatedHighlight ? "right-1.5 top-1.5 z-20" : "inset-0 border-[3px] border-danger bg-danger/[0.04]",
          )}
        >
          {hasLocatedHighlight ? (
            <span className="rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-medium leading-none text-white shadow">
              {index} 未定位到元素
            </span>
          ) : (
            <span className="absolute left-1.5 top-1.5 grid size-5 place-items-center rounded-full border-2 border-white bg-danger text-[11px] font-bold leading-none text-white shadow">
              {index}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function SnapshotThumb({
  check,
  visual,
  onOpen,
}: {
  check: VerificationCheck;
  visual: CheckVisual;
  onOpen: () => void;
}) {
  return (
    <div
      data-check-visual={check.id}
      className="relative mt-1.5 overflow-hidden rounded-lg border border-danger/25 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.06)]"
    >
      <SnapshotFrame visual={visual} title={`问题现场快照：${check.title}`} />
      <button
        type="button"
        onClick={onOpen}
        aria-label={`查看问题现场：${check.title}`}
        className="group absolute inset-0 z-10 cursor-zoom-in rounded-lg outline-none transition focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1"
      >
        <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm transition group-hover:bg-slate-900/85">
          <Eye size={10} aria-hidden="true" />
          点击放大
        </span>
      </button>
    </div>
  );
}

export function FailureSnapshotDialog({
  check,
  visual,
  onClose,
  onManualVerify,
  onWaiveCheck,
  waiving,
  waived,
}: {
  check: VerificationCheck;
  visual: CheckVisual;
  onClose: () => void;
  onManualVerify?: () => void;
  onWaiveCheck?: (check: VerificationCheck) => void;
  waiving?: boolean;
  waived?: { at: number; note?: string };
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const summary = useMemo(() => summarizeFailure(check, visual), [check, visual]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="failure-snapshot-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div ref={dialogRef} className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl">
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="failure-snapshot-title" className="text-sm font-semibold text-ink">
                问题现场：{check.title}
              </h2>
              {waived ? (
                <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn">人工关闭</span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs text-muted">
              {waived
                ? `该检查已于 ${new Date(waived.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 人工确认无需处理${waived.note ? `（${waived.note}）` : ""}。`
                : `这是自动验收失败时的页面快照，红框标出需要核对的位置${summary.legend.length > 1 ? `（共 ${summary.legend.length} 处）` : ""}。`}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="关闭问题现场"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-subtle hover:text-ink"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="overflow-hidden rounded-xl border border-danger/20 bg-white">
            <SnapshotFrame visual={visual} title={`问题现场大图：${check.title}`} />
          </div>

          <div className="mt-3 rounded-xl border border-line bg-subtle/60 px-3 py-2 text-xs leading-relaxed">
            {summary.expected ? (
              <div>
                <span className="text-muted">期望：</span>
                <span className="font-medium text-ink">{summary.expected}</span>
              </div>
            ) : null}
            <div className={summary.expected ? "mt-0.5" : ""}>
              <span className="text-muted">页面实际：</span>
              <span className="break-words text-danger">{summary.actual}</span>
            </div>
          </div>

          {summary.legend.length > 1 || (summary.legend.length === 1 && summary.legend[0].label) ? (
            <ul className="mt-2.5 flex flex-col gap-1.5">
              {summary.legend.map((item) => (
                <li key={item.index} className="flex items-start gap-2 text-xs leading-relaxed text-ink">
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-danger text-[11px] font-bold leading-none text-white">
                    {item.index}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={item.step ? "text-muted" : undefined}>{item.step ? `第 ${item.step} 步：` : ""}</span>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          {check.detail ? (
            <details className="mt-2.5 text-[11px] leading-relaxed text-muted">
              <summary className="cursor-pointer select-none text-muted transition hover:text-ink">诊断详情</summary>
              <div className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-subtle/70 px-2.5 py-2">
                {humanizeLegacyText(check.detail, visual)}
              </div>
              {check.errors?.length ? (
                <div className="mt-1 whitespace-pre-wrap break-words text-danger/80">页面报错：{check.errors.join("；")}</div>
              ) : null}
            </details>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-panel px-4 py-3">
          {!waived && onManualVerify && (
            <button
              type="button"
              onClick={() => { onClose(); onManualVerify(); }}
              className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-subtle"
            >
              手动验证
            </button>
          )}
          {!waived && onWaiveCheck && (
            <button
              type="button"
              disabled={waiving}
              onClick={() => { onWaiveCheck(check); onClose(); }}
              className="rounded-lg border border-warn/25 bg-white px-3 py-1.5 text-xs font-medium text-warn transition hover:bg-warn-soft disabled:opacity-40"
            >
              {waiving ? "关闭中…" : "确认没问题，关闭此项"}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
