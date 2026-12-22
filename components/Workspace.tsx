"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { APP_KEY_MAX, APP_VALUE_MAX, withRuntime } from "@/lib/preview";

type Project = { id: string; title: string };
type Seed = { slug: string; title: string; description: string };
type Version = { id: string; seq: number; summary: string; html: string };
type Detail = {
  project: Project & { current_version_id: string | null };
  messages: { id: string; role: string; content: string }[];
  versions: Version[];
};
type OnEvent = (event: string, data: Record<string, unknown>) => void;

const EXAMPLES = ["做一个记账应用，可以添加、删除支出并统计总额", "做一个番茄钟，带任务清单", "做一个习惯打卡工具，按天记录"];
const button = "rounded-md bg-teal-700 px-4 py-2 text-white disabled:opacity-40";

export default function Workspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [seeds, setSeeds] = useState<Seed[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [prompt, setPrompt] = useState("");
  const [modifyPrompt, setModifyPrompt] = useState("");
  const [planDraft, setPlanDraft] = useState<string | null>(null);
  const [viewVersionId, setViewVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState("");
  const [steps, setSteps] = useState<string[]>([]);
  const [chars, setChars] = useState(0);
  const [error, setError] = useState("");
  const [appError, setAppError] = useState("");
  const [showCode, setShowCode] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const appData = useRef<Record<string, unknown>>({});
  const writes = useRef<Promise<void>>(Promise.resolve());

  const refresh = useCallback(async () => {
    const res = await fetch("/api/projects");
    if (res.ok) setProjects((await res.json()).projects);
  }, []);

  const open = useCallback(async (id: string) => {
    setError("");
    setAppError("");
    setSteps([]);
    setPlanDraft(null);
    setRunId("");
    setViewVersionId(null);
    history.replaceState(null, "", id ? `#${id}` : location.pathname);
    if (!id) {
      appData.current = {};
      return setDetail(null);
    }
    const [res, dataRes] = await Promise.all([
      fetch(`/api/projects/${id}`),
      fetch(`/api/projects/${id}/data`),
    ]);
    setDetail(res.ok ? await res.json() : null);
    appData.current = dataRes.ok ? ((await dataRes.json()).data ?? {}) : {};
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
    // 首次加载：列表 + 地址栏里记住的项目
    const timer = setTimeout(() => { refresh(); open(location.hash.slice(1)); }, 0);
    return () => clearTimeout(timer);
  }, [refresh, open]);

  useEffect(() => {
    fetch("/api/seeds").then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.seeds) setSeeds(d.seeds); }).catch(() => {});
  }, []);

  async function run(id: string, body?: object, onEvent?: OnEvent) {
    setBusy(true); setSteps([]); setChars(0); setError(""); setAppError(""); setRunId("");
    let failure = "";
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
          if (event === "error") { failure = data.message; finished = true; }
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
    setError(failure);
    setBusy(false);
    refresh();
    return failure;
  }

  async function planFor(id: string) {
    let steps: string[] = [];
    const failure = await run(id, { kind: "plan" }, (event, data) => {
      if (event === "plan" && Array.isArray(data.steps)) steps = data.steps.map(String);
    });
    if (!failure && steps.length) setPlanDraft(steps.join("\n"));
    return failure;
  }

  async function create() {
    setBusy(true); setError("");
    const res = await fetch("/api/projects", { method: "POST", body: JSON.stringify({ prompt }) });
    const data = await res.json().catch(() => null);
    if (!res.ok) { setError(data?.error ?? "创建失败"); setBusy(false); return; }
    setPrompt("");
    await open(data.id);
    await planFor(data.id);
  }

  async function confirmPlan() {
    if (!detail || planDraft === null) return;
    const draft = planDraft;
    const steps = draft.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
    if (!steps.length) return setError("请至少保留一条步骤");
    const failure = await run(detail.project.id, { kind: "generate", plan: steps });
    if (failure) setPlanDraft(draft);
  }

  async function modify() {
    if (!detail) return;
    const text = modifyPrompt.trim();
    setModifyPrompt("");
    const failure = await run(detail.project.id, { kind: "modify", prompt: text });
    if (failure) setModifyPrompt(text);
  }

  async function openSeed(slug: string) {
    setBusy(true); setError("");
    const res = await fetch(`/api/seeds/${slug}`, { method: "POST" });
    const data = await res.json().catch(() => null);
    if (!res.ok) { setError(data?.error ?? "打开失败"); setBusy(false); return; }
    await open(data.id);
    setBusy(false);
    refresh();
  }

  async function fixError() {
    if (!detail || !appError) return;
    const error = appError;
    setAppError("");
    const failure = await run(detail.project.id, { kind: "fix", error });
    if (failure) setAppError(error);
  }

  async function stop() {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: "POST" }).catch(() => {});
  }

  async function rollback(versionId: string) {
    if (!detail) return;
    setBusy(true); setError(""); setSteps([]);
    let failure = "";
    const res = await fetch(`/api/projects/${detail.project.id}/rollback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId }),
    });
    if (!res.ok) failure = (await res.json().catch(() => null))?.error ?? "回滚失败";
    await open(detail.project.id);
    setError(failure);
    setBusy(false);
    refresh();
  }

  const versions = detail?.versions ?? [];
  const current = versions.find((v) => v.id === detail?.project.current_version_id) ?? versions.at(-1);
  const shown = versions.find((v) => v.id === viewVersionId) ?? current;

  return (
    <main className="flex min-h-screen flex-col md:h-screen md:flex-row">
      <aside className="flex w-full flex-col gap-4 overflow-y-auto border-b border-slate-200 p-4 md:w-96 md:border-b-0 md:border-r">
        <header className="flex items-center justify-between">
          <h1 className="text-lg font-semibold">Atoms Demo</h1>
          <button className="text-sm text-teal-700" disabled={busy} onClick={() => open("")}>新建应用</button>
        </header>

        {!detail && (
          <>
            <textarea className="h-28 rounded-md border border-slate-300 p-3" maxLength={2000} value={prompt}
              onChange={(e) => setPrompt(e.target.value)} placeholder="描述你想做的应用" />
            <button className={button} disabled={busy || !prompt.trim()} onClick={create}>生成应用</button>
            {seeds.length > 0 && (
              <>
                <h2 className="mt-2 text-sm font-medium">预置项目</h2>
                {seeds.map((s) => (
                  <button key={s.slug} className="rounded-md border border-slate-200 p-2 text-left text-sm disabled:opacity-40"
                    disabled={busy} onClick={() => openSeed(s.slug)}>
                    <span className="font-medium">{s.title}</span>
                    <span className="ml-2 text-slate-500">{s.description}</span>
                  </button>
                ))}
              </>
            )}
            <h2 className="text-sm font-medium">示例需求</h2>
            {EXAMPLES.map((text) => (
              <button key={text} className="rounded-md border border-slate-200 p-2 text-left text-sm" onClick={() => setPrompt(text)}>{text}</button>
            ))}
            {projects.length > 0 && <h2 className="mt-2 text-sm font-medium">我的应用</h2>}
            {projects.map((p) => (
              <button key={p.id} className="truncate text-left text-sm hover:underline" onClick={() => open(p.id)}>{p.title}</button>
            ))}
          </>
        )}

        {detail?.messages.map((m) => (
          <p key={m.id} className={`whitespace-pre-wrap rounded-md p-3 text-sm ${m.role === "user" ? "bg-slate-100" : "bg-teal-50"}`}>{m.content}</p>
        ))}
        {steps.length > 0 && (
          <ol className="list-decimal pl-5 text-sm text-slate-600">
            {steps.map((s, i) => <li key={i}>{s}{busy && i === steps.length - 1 && chars > 0 && `（已接收 ${chars} 字符）`}</li>)}
          </ol>
        )}
        {busy && (
          <button className="self-start text-sm text-red-700 disabled:opacity-40" disabled={!runId} onClick={stop}>停止生成</button>
        )}
        {error && <p role="alert" className={`text-sm ${error.startsWith("已停止") ? "text-amber-700" : "text-red-700"}`}>{error}</p>}

        {detail && planDraft !== null && (
          <div className="flex flex-col gap-2 rounded-md border border-teal-200 bg-teal-50/50 p-3">
            <h2 className="text-sm font-medium">确认实现步骤（每行一步，可修改）</h2>
            <textarea className="h-32 rounded-md border border-slate-300 bg-white p-2 text-sm" value={planDraft}
              placeholder="每行一步" disabled={busy} onChange={(e) => setPlanDraft(e.target.value)} />
            <div className="flex gap-2">
              <button className={button} disabled={busy || !planDraft.trim()} onClick={confirmPlan}>确认并生成</button>
              <button className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-40" disabled={busy}
                onClick={() => planFor(detail.project.id)}>重新规划</button>
            </div>
          </div>
        )}

        {detail && versions.length > 0 && (
          <div className="flex flex-col gap-2">
            <textarea className="h-20 rounded-md border border-slate-300 p-2 text-sm" maxLength={2000} value={modifyPrompt}
              disabled={busy} onChange={(e) => setModifyPrompt(e.target.value)} placeholder="描述要修改的地方，如：增加按月份筛选" />
            <button className={button} disabled={busy || !modifyPrompt.trim()} onClick={modify}>
              {busy ? "处理中…" : "发送修改"}
            </button>
          </div>
        )}
        {detail && planDraft === null && (
          <button className="text-sm text-teal-700 disabled:opacity-40" disabled={busy} onClick={() => run(detail.project.id)}>
            {current ? "从头重新生成" : "开始生成"}
          </button>
        )}
      </aside>

      <section className="flex min-h-[70vh] flex-1 flex-col">
        {shown ? (
          <>
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-sm">
              <select className="rounded border border-slate-300 bg-white px-2 py-1" aria-label="选择版本"
                disabled={busy} value={shown.id} onChange={(e) => setViewVersionId(e.target.value)}>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>版本 {v.seq}{v.id === current?.id ? "（当前）" : ""}</option>
                ))}
              </select>
              <span className="min-w-0 flex-1 truncate text-slate-500" title={shown.summary}>{shown.summary}</span>
              {shown.id !== current?.id && (
                <button className="rounded-md bg-amber-600 px-3 py-1 text-white disabled:opacity-40" disabled={busy}
                  onClick={() => rollback(shown.id)}>回滚到此版本</button>
              )}
              <button className="text-teal-700" onClick={() => setShowCode(!showCode)}>{showCode ? "看预览" : "看代码"}</button>
            </div>
            {appError && (
              <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
                <span className="min-w-0 flex-1 truncate" title={appError}>应用运行出错：{appError}</span>
                <button className="rounded-md bg-red-700 px-3 py-1 text-white disabled:opacity-40" disabled={busy}
                  onClick={fixError}>一键修复</button>
              </div>
            )}
            {showCode
              ? <pre className="flex-1 overflow-auto p-4 text-xs">{shown.html}</pre>
              : <iframe ref={iframeRef} key={shown.id} title="应用预览" className="w-full flex-1 bg-white text-black" sandbox="allow-scripts allow-forms allow-modals" srcDoc={withRuntime(shown.html)} />}
          </>
        ) : (
          <p className="m-auto p-8 text-slate-500">{busy ? "正在生成，通常需要一到两分钟" : "生成的应用会显示在这里"}</p>
        )}
      </section>
    </main>
  );
}
