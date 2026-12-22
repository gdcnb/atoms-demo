"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert, Loader2, Sparkles } from "lucide-react";
import { withRuntime } from "@/lib/preview";
import { useAppBridge } from "@/components/workspace/useAppBridge";

type Manifest = { slug: string; title: string; html: string; versionSeq: number; publishedAt: number };
type LoadState =
  | { slug: string; status: "ready"; app: Manifest }
  | { slug: string; status: "not_found" | "error" };

export default function PublishedApp({ slug }: { slug: string }) {
  const [state, setState] = useState<LoadState | null>(null);
  const [appError, setAppError] = useState("");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const appData = useRef<Record<string, unknown>>({});

  useEffect(() => {
    let cancelled = false;
    appData.current = {};
    (async () => {
      try {
        const res = await fetch(`/api/apps/${encodeURIComponent(slug)}`, { cache: "no-store" });
        if (!res.ok) {
          if (!cancelled) setState({ slug, status: res.status === 404 ? "not_found" : "error" });
          return;
        }
        const manifest = (await res.json()) as Manifest;
        const dataRes = await fetch(`/api/apps/${encodeURIComponent(slug)}/data`, { cache: "no-store" });
        const data = dataRes.ok ? ((await dataRes.json()).data ?? {}) : {};
        if (cancelled) return;
        appData.current = data;
        setState({ slug, status: "ready", app: manifest });
        document.title = manifest.title || "Atoms 应用";
      } catch {
        if (!cancelled) setState({ slug, status: "error" });
      }
    })();
    return () => { cancelled = true; };
  }, [slug]);

  const current = state && state.slug === slug ? state : null;
  const ready = current?.status === "ready" ? current.app : null;
  useAppBridge({
    iframeRef,
    dataRef: appData,
    enabled: !!ready,
    putUrl: `/api/apps/${encodeURIComponent(slug)}/data`,
    onAppError: setAppError,
  });

  if (!current) {
    return (
      <main className="grid h-dvh place-items-center bg-canvas text-sm text-muted">
        <span className="inline-flex items-center gap-2" role="status">
          <Loader2 size={16} className="animate-spin text-brand" aria-hidden="true" />
          正在加载应用…
        </span>
      </main>
    );
  }

  if (current.status !== "ready") {
    const notFound = current.status === "not_found";
    return (
      <main className="grid h-dvh place-items-center bg-canvas px-4">
        <div className="w-full max-w-sm rounded-2xl border border-line bg-panel p-6 text-center shadow-[0_8px_30px_rgba(15,23,42,0.06)]">
          <div className="mx-auto grid size-11 place-items-center rounded-xl bg-subtle text-muted">
            <Sparkles size={19} aria-hidden="true" />
          </div>
          <h1 className="mt-3 text-base font-semibold text-ink">
            {notFound ? "应用不存在或已取消发布" : "应用加载失败"}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            {notFound ? "请确认链接是否正确，或联系应用创建者重新发布。" : "请检查网络连接后重试。"}
          </p>
          {!notFound && (
            <button
              type="button"
              onClick={() => location.reload()}
              className="mt-4 rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-strong"
            >
              重新加载
            </button>
          )}
          <p className="mt-4 text-[11px] text-faint">Atoms Demo</p>
        </div>
      </main>
    );
  }

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-white">
      <iframe
        ref={iframeRef}
        key={current.app.slug}
        title={current.app.title || "应用预览"}
        className="h-full w-full border-0 bg-white text-black"
        sandbox="allow-scripts allow-forms allow-modals"
        srcDoc={withRuntime(current.app.html)}
      />
      {appError && (
        <div
          role="alert"
          className="fixed bottom-4 left-1/2 z-10 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-full border border-danger/20 bg-panel px-4 py-2 text-xs text-danger shadow-lg"
        >
          <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate" title={appError}>应用运行出错</span>
          <button type="button" onClick={() => location.reload()} className="shrink-0 font-medium underline">
            刷新
          </button>
        </div>
      )}
    </main>
  );
}
