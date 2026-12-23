"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { withRuntime } from "@/lib/preview";

// 尚未保存为版本的候选预览：沙箱 + 内存数据，供用户手动点一遍确认自动验收是否误判
export default function CandidatePreviewDialog({
  runId,
  html,
  onClose,
}: {
  runId: string;
  html: string;
  onClose: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const store = useRef<Record<string, unknown>>({});

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type !== "app-storage-get" && msg.type !== "app-storage-set") return;
      const reply = (payload: object) => {
        iframeRef.current?.contentWindow?.postMessage({ type: "app-storage-result", id: msg.id, ...payload }, "*");
      };
      if (msg.type === "app-storage-get") {
        const value = Object.prototype.hasOwnProperty.call(store.current, msg.key) ? store.current[msg.key] : null;
        reply({ ok: true, value });
      } else {
        try {
          store.current[msg.key] = JSON.parse(JSON.stringify(msg.value));
          reply({ ok: true, value: null });
        } catch {
          reply({ ok: false, error: "数据无法保存" });
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="candidate-preview-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="flex h-[min(86vh,760px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="candidate-preview-title" className="text-sm font-semibold text-ink">手动验证候选应用</h2>
            <p className="mt-0.5 text-xs text-muted">
              这是尚未保存的候选，使用临时数据，不会影响已有版本和数据。确认没问题后可回到对话区关闭对应检查项。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭候选预览"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-subtle hover:text-ink"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <iframe
          ref={iframeRef}
          title="候选应用手动验证"
          className="min-h-0 w-full flex-1 bg-white"
          sandbox="allow-scripts allow-forms allow-modals"
          srcDoc={withRuntime(html)}
        />
        <div className="border-t border-line bg-subtle/50 px-4 py-2 text-[11px] text-faint">
          候选任务 {runId.slice(0, 8)} · 沙箱运行，无网络请求
        </div>
      </div>
    </div>
  );
}
