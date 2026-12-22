"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CircleAlert, X } from "lucide-react";
import { APP_KEY_MAX, APP_VALUE_MAX } from "@/lib/preview";
import Composer from "./workspace/Composer";
import HomeWelcome from "./workspace/HomeWelcome";
import PreviewPane from "./workspace/PreviewPane";
import Sidebar from "./workspace/Sidebar";
import Thread from "./workspace/Thread";
import { buildTurns } from "./workspace/turns";
import type { LiveRun, Project, ProjectDetail, Run, RunKind, Seed, Version } from "./workspace/types";
import { cn } from "./workspace/utils";

type OnEvent = (event: string, data: Record<string, unknown>) => void;

const SIDEBAR_KEY = "atoms:sidebar-collapsed";
const sidebarListeners = new Set<() => void>();
function subscribeSidebar(cb: () => void) {
  sidebarListeners.add(cb);
  return () => { sidebarListeners.delete(cb); };
}
function getSidebarSnapshot() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}
const getSidebarServerSnapshot = () => false;

export default function Workspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [seeds, setSeeds] = useState<Seed[]>([]);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [composer, setComposer] = useState("");
  const [planDraft, setPlanDraft] = useState<string[] | null>(null);
  const [viewVersionId, setViewVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState("");
  const [activeKind, setActiveKind] = useState<RunKind | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const [chars, setChars] = useState(0);
  const [liveUserText, setLiveUserText] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [appError, setAppError] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<Version | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarCollapsed = useSyncExternalStore(subscribeSidebar, getSidebarSnapshot, getSidebarServerSnapshot);
  const [mobileTab, setMobileTab] = useState<"chat" | "preview">("chat");

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const appData = useRef<Record<string, unknown>>({});
  const writes = useRef<Promise<void>>(Promise.resolve());

  const refresh = useCallback(async () => {
    const res = await fetch("/api/projects");
    if (res.ok) setProjects((await res.json()).projects);
  }, []);

  const open = useCallback(async (id: string) => {
    setNotice("");
    setAppError("");
    setSteps([]);
    setRunId("");
    setActiveKind(null);
    setLiveUserText(null);
    setChars(0);
    setPlanDraft(null);
    setViewVersionId(null);
    setShowCode(false);
    setRollbackTarget(null);
    setComposer("");
    history.replaceState(null, "", id ? `#${id}` : location.pathname);
    if (!id) {
      appData.current = {};
      setDetail(null);
      return;
    }
    const [res, dataRes] = await Promise.all([
      fetch(`/api/projects/${id}`),
      fetch(`/api/projects/${id}/data`),
    ]);
    const data: ProjectDetail | null = res.ok ? await res.json() : null;
    setDetail(data);
    appData.current = dataRes.ok ? ((await dataRes.json()).data ?? {}) : {};
    if (data && data.versions.length === 0) {
      const lastRun = data.runs.at(-1);
      if (lastRun && lastRun.kind === "plan" && lastRun.status === "succeeded" && lastRun.steps.length >= 2) {
        setPlanDraft(lastRun.steps);
      }
    }
  }, []);

  const projectId = detail?.project.id;
  useEffect(() => {
    if (!projectId) return;
    const reply = (id: unknown, payload: object) => {
      iframeRef.current?.contentWindow?.postMessage({ type: "app-storage-result", id, ...payload }, "*");
    };
    async function onMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "app-error") {
        const text = typeof msg.message === "string" && msg.message.trim() ? msg.message.trim().slice(0, 500) : "脚本执行出错";
        setAppError(text);
        return;
      }

      if (msg.type === "app-storage-get") {
        const key = msg.key;
        if (typeof key !== "string" || !key || key.length > APP_KEY_MAX) return reply(msg.id, { ok: false, error: "无效的数据键" });
        const value = Object.prototype.hasOwnProperty.call(appData.current, key) ? appData.current[key] : null;
        return reply(msg.id, { ok: true, value });
      }

      if (msg.type === "app-storage-set") {
        const { id, key, value } = msg;
        if (typeof key !== "string" || !key || key.length > APP_KEY_MAX) return reply(id, { ok: false, error: "无效的数据键" });
        let serialized: string | undefined;
        try { serialized = JSON.stringify(value); } catch {}
        if (serialized === undefined) return reply(id, { ok: false, error: "数据无法保存" });
        if (serialized.length > APP_VALUE_MAX) return reply(id, { ok: false, error: "单条数据过大" });
        const task = writes.current.then(async () => {
          try {
            const res = await fetch(`/api/projects/${projectId}/data`, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ key, value }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "保存失败");
            appData.current[key] = JSON.parse(serialized!);
            reply(id, { ok: true, value: null });
          } catch (e) {
            reply(id, { ok: false, error: e instanceof Error ? e.message : "保存失败" });
          }
        });
        writes.current = task.catch(() => {});
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [projectId]);

  useEffect(() => {
    const timer = setTimeout(() => { refresh(); open(location.hash.slice(1)); }, 0);
    return () => clearTimeout(timer);
  }, [refresh, open]);

  useEffect(() => {
    fetch("/api/seeds").then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.seeds) setSeeds(d.seeds); }).catch(() => {});
  }, []);

  function toggleSidebarCollapsed() {
    try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? "0" : "1"); } catch {}
    sidebarListeners.forEach((cb) => cb());
  }

  useEffect(() => {
    if (!rollbackTarget) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setRollbackTarget(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rollbackTarget]);

  async function run(id: string, body?: object, onEvent?: OnEvent, opts?: { userText?: string | null }) {
    setBusy(true);
    setSteps([]);
    setChars(0);
    setNotice("");
    setAppError("");
    setRunId("");
    setLiveUserText(opts?.userText ?? null);
    const kind: RunKind = body && typeof (body as { kind?: unknown }).kind === "string"
      ? ((body as { kind: RunKind }).kind)
      : "generate";
    setActiveKind(kind);
    let failure = "";
    let streamReported = false;
    try {
      const res = await fetch(`/api/projects/${id}/runs`, {
        method: "POST",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? "请求失败");
      let buffer = "", finished = false;
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
        buffer += chunk;
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop()!;
        for (const block of blocks) {
          const [, event, json] = block.match(/^event: (\w+)\ndata: (.*)$/) ?? [];
          if (!event) continue;
          const data = JSON.parse(json);
          if (event === "run") setRunId(data.id);
          if (event === "step") { setSteps((s) => [...s, data.text]); setChars(0); }
          if (event === "delta") setChars((n) => n + data.length);
          if (event === "error") { failure = data.message; finished = true; streamReported = true; }
          if (event === "done") finished = true;
          onEvent?.(event, data);
        }
      }
      if (!finished) failure = "连接中断，稍后刷新查看结果";
    } catch (e) {
      failure = e instanceof Error ? e.message : "请求失败";
    }
    await open(id);
    if (failure === "已停止生成") failure = "已停止生成，当前版本保持不变";
    if (failure && !streamReported) setNotice(failure);
    setBusy(false);
    refresh();
    return failure;
  }

  async function planFor(id: string) {
    let stepsFromEvent: string[] = [];
    const failure = await run(id, { kind: "plan" }, (event, data) => {
      if (event === "plan" && Array.isArray(data.steps)) stepsFromEvent = data.steps.map(String);
    });
    if (!failure && stepsFromEvent.length) setPlanDraft(stepsFromEvent);
    return failure;
  }

  async function submitComposer(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    if (!detail) {
      setBusy(true);
      setNotice("");
      const res = await fetch("/api/projects", { method: "POST", body: JSON.stringify({ prompt: text }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice(data?.error ?? "创建失败");
        setBusy(false);
        return;
      }
      setComposer("");
      await open(data.id);
      await planFor(data.id);
      return;
    }
    if (detail.versions.length === 0) return;
    setComposer("");
    const failure = await run(detail.project.id, { kind: "modify", prompt: text }, undefined, { userText: text });
    if (failure) setComposer(text);
  }

  async function confirmPlan(steps: string[]) {
    if (!detail) return;
    const clean = steps.map((s) => s.trim()).filter(Boolean).slice(0, 8);
    if (!clean.length) return;
    const draft = planDraft ?? clean;
    const failure = await run(detail.project.id, { kind: "generate", plan: clean });
    if (failure) setPlanDraft(draft);
  }

  async function openSeed(slug: string) {
    setBusy(true);
    setNotice("");
    const res = await fetch(`/api/seeds/${slug}`, { method: "POST" });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setNotice(data?.error ?? "打开失败");
      setBusy(false);
      return;
    }
    await open(data.id);
    setBusy(false);
    setMobileTab("preview");
    refresh();
  }

  async function fixError() {
    if (!detail || !appError) return;
    const error = appError;
    setAppError("");
    const failure = await run(detail.project.id, { kind: "fix", error }, undefined, { userText: `修复运行报错：${error}` });
    if (failure) setAppError(error);
  }

  async function stop() {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: "POST" }).catch(() => {});
  }

  async function doRollback(version: Version) {
    if (!detail || busy) return;
    setRollbackTarget(null);
    setBusy(true);
    setNotice("");
    setSteps([]);
    setActiveKind(null);
    setLiveUserText(null);
    let failure = "";
    const res = await fetch(`/api/projects/${detail.project.id}/rollback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId: version.id }),
    });
    if (!res.ok) failure = (await res.json().catch(() => null))?.error ?? "回滚失败";
    await open(detail.project.id);
    if (failure) setNotice(failure);
    setBusy(false);
    setMobileTab("preview");
    refresh();
  }

  async function retryRun(runToRetry: Run, userText?: string) {
    if (!detail || busy) return;
    if (runToRetry.kind === "plan") {
      await planFor(detail.project.id);
      return;
    }
    if (runToRetry.kind === "generate") {
      const plans = detail.runs.filter((r) => r.kind === "plan" && r.status === "succeeded");
      await run(detail.project.id, { kind: "generate", plan: plans.at(-1)?.steps });
      return;
    }
    if (runToRetry.kind === "modify") {
      const prompt = (userText ?? "").trim();
      if (!prompt) return;
      await run(detail.project.id, { kind: "modify", prompt }, undefined, { userText: prompt });
      return;
    }
    if (runToRetry.kind === "fix") {
      const error = (userText ?? "").replace(/^修复运行报错：/, "").trim();
      if (!error) return;
      await run(detail.project.id, { kind: "fix", error }, undefined, { userText });
    }
  }

  const versions = detail?.versions ?? [];
  const current = versions.find((v) => v.id === detail?.project.current_version_id) ?? versions.at(-1);
  const shown = versions.find((v) => v.id === viewVersionId) ?? current;
  const turns = useMemo(() => (detail ? buildTurns(detail) : []), [detail]);

  const waitingForPlan = planDraft !== null;
  const composerMode: "create" | "modify" | "waiting" = !detail
    ? "create"
    : versions.length > 0 && !waitingForPlan
      ? "modify"
      : "waiting";
  const live: LiveRun | null = busy && activeKind
    ? { kind: activeKind, steps, chars, userText: liveUserText }
    : null;

  return (
    <main className="flex h-dvh w-full overflow-hidden bg-canvas text-ink">
      <aside
        className={cn(
          "hidden shrink-0 overflow-hidden border-r border-line transition-[width] duration-200 lg:block",
          sidebarCollapsed ? "lg:w-14" : "lg:w-64",
        )}
      >
        <Sidebar
          projects={projects}
          activeId={detail?.project.id ?? null}
          busy={busy}
          collapsed={sidebarCollapsed}
          onToggle={toggleSidebarCollapsed}
          onNew={() => { open(""); setMobileTab("chat"); }}
          onOpen={(id) => { open(id); setMobileTab("chat"); }}
        />
      </aside>

      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="关闭侧栏遮罩"
            className="absolute inset-0 bg-slate-900/30"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl">
            <Sidebar
              projects={projects}
              activeId={detail?.project.id ?? null}
              busy={busy}
              onNew={() => { setSidebarOpen(false); open(""); setMobileTab("chat"); }}
              onOpen={(id) => { setSidebarOpen(false); open(id); setMobileTab("chat"); }}
              onClose={() => setSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 lg:hidden">
          <button
            type="button"
            aria-label="打开项目列表"
            onClick={() => setSidebarOpen(true)}
            className="grid size-8 place-items-center rounded-lg text-muted transition hover:bg-subtle"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </button>
          <div className="min-w-0 flex-1 truncate text-sm font-semibold">
            {detail?.project.title ?? "Atoms Demo"}
          </div>
          <div role="tablist" aria-label="工作区视图" className="flex rounded-lg bg-subtle p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "chat"}
              onClick={() => setMobileTab("chat")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                mobileTab === "chat" ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted",
              )}
            >
              对话
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "preview"}
              onClick={() => setMobileTab("preview")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                mobileTab === "preview" ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted",
              )}
            >
              预览
            </button>
          </div>
        </header>

        <div className="flex min-h-0 min-w-0 flex-1">
          <section
            className={cn(
              "min-h-0 min-w-0 flex-col border-r border-line bg-panel lg:flex lg:shrink-0 lg:flex-none",
              sidebarCollapsed
                ? "lg:w-[clamp(420px,38vw,560px)] xl:w-[clamp(480px,38vw,620px)]"
                : "lg:w-[400px] xl:w-[460px]",
              mobileTab === "chat" ? "flex flex-1" : "hidden",
            )}
          >
            <div className="hidden h-12 shrink-0 items-center gap-2 border-b border-line px-4 lg:flex">
              {detail ? (
                <>
                  <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{detail.project.title}</h1>
                  <span className="shrink-0 text-[11px] text-faint">{versions.length} 个版本</span>
                </>
              ) : (
                <h1 className="text-sm font-semibold">新建应用</h1>
              )}
            </div>

            <div className="flex min-h-0 flex-1 flex-col">
              {detail ? (
                <Thread
                  turns={turns}
                  detail={detail}
                  planDraft={planDraft}
                  busy={busy}
                  activeKind={activeKind}
                  live={live}
                  currentVersionId={current?.id}
                  onPlanChange={setPlanDraft}
                  onConfirmPlan={confirmPlan}
                  onReplan={() => planFor(detail.project.id)}
                  onViewVersion={(id) => { setViewVersionId(id); setShowCode(false); setMobileTab("preview"); }}
                  onRequestRollback={setRollbackTarget}
                  onRetryRun={retryRun}
                  onGenerateDirect={() => run(detail.project.id)}
                />
              ) : (
                <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                  <HomeWelcome
                    seeds={seeds}
                    busy={busy}
                    onOpenSeed={openSeed}
                    onPickExample={(text) => setComposer(text)}
                  />
                </div>
              )}

              {notice && (
                <div
                  role="alert"
                  className="mx-3 mb-2 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2 text-xs text-danger sm:mx-4"
                >
                  <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span className="flex-1 leading-relaxed">{notice}</span>
                  <button type="button" aria-label="关闭提示" onClick={() => setNotice("")} className="rounded p-0.5 hover:bg-danger/10">
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}

              <Composer
                value={composer}
                onChange={setComposer}
                onSubmit={submitComposer}
                busy={busy}
                onStop={stop}
                mode={composerMode}
                placeholder={
                  busy
                    ? composerMode === "modify"
                      ? "正在修改应用…"
                      : "正在生成应用…"
                    : composerMode === "create"
                      ? "描述你想做的应用，例如：一个记账本…"
                      : composerMode === "modify"
                        ? "描述要修改的地方，例如：把按钮改成「记一笔」…"
                        : waitingForPlan
                          ? "请先确认上方实现计划"
                          : "当前项目还没有生成应用"
                }
                hint={
                  busy
                    ? "正在处理中，可随时停止"
                    : composerMode === "create"
                      ? "Enter 发送 · Shift+Enter 换行"
                      : composerMode === "modify"
                        ? "会基于当前版本生成新版本，应用数据保留"
                        : waitingForPlan
                          ? "确认计划后会开始生成"
                          : "可以在对话中重试或重新规划"
                }
                suggestions={composerMode === "modify" ? ["优化手机端样式", "增加筛选功能", "改进空状态提示"] : []}
                activeVersionSeq={composerMode === "modify" ? current?.seq ?? null : null}
              />
            </div>
          </section>

          <section
            className={cn(
              "min-h-0 min-w-0 flex-1 flex-col bg-canvas lg:flex",
              mobileTab === "preview" ? "flex" : "hidden",
            )}
          >
            <PreviewPane
              detail={detail}
              busy={busy}
              activeKind={activeKind}
              shown={shown}
              current={current}
              versions={versions}
              showCode={showCode}
              onToggleCode={() => setShowCode((v) => !v)}
              onSelectVersion={(id) => setViewVersionId(id)}
              onShowCurrent={() => setViewVersionId(null)}
              onRequestRollback={setRollbackTarget}
              appError={appError}
              onFixError={fixError}
              onRefreshPreview={() => setPreviewNonce((n) => n + 1)}
              previewKey={shown ? `${shown.id}-${previewNonce}` : "empty"}
              iframeRef={iframeRef}
            />
          </section>
        </div>
      </div>

      {rollbackTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setRollbackTarget(null); }}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rollback-title"
            className="w-full max-w-sm rounded-2xl border border-line bg-panel p-5 shadow-2xl"
          >
            <h2 id="rollback-title" className="text-base font-semibold text-ink">回滚到版本 {rollbackTarget.seq}？</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              会把版本 {rollbackTarget.seq} 的内容复制成一个新版本并设为当前版本。旧版本都会保留，已保存的应用数据不会丢失。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => setRollbackTarget(null)}
                className="rounded-lg border border-line bg-white px-3.5 py-2 text-sm text-ink transition hover:bg-subtle disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => doRollback(rollbackTarget)}
                className="rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-white transition hover:bg-brand-strong disabled:opacity-40"
              >
                {busy ? "回滚中…" : "确认回滚"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
