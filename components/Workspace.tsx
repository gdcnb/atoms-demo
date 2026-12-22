"use client";

import { useCallback, useEffect, useState } from "react";
import { withRuntime } from "@/lib/preview";

type Project = { id: string; title: string };
type Detail = {
  project: Project;
  messages: { id: string; role: string; content: string }[];
  versions: { id: string; seq: number; html: string }[];
};

const EXAMPLES = ["做一个记账应用，可以添加、删除支出并统计总额", "做一个番茄钟，带任务清单", "做一个习惯打卡工具，按天记录"];
const button = "rounded-md bg-teal-700 px-4 py-2 text-white disabled:opacity-40";

export default function Workspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [chars, setChars] = useState(0);
  const [error, setError] = useState("");
  const [showCode, setShowCode] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/projects");
    if (res.ok) setProjects((await res.json()).projects);
  }, []);

  const open = useCallback(async (id: string) => {
    setError("");
    setSteps([]);
    history.replaceState(null, "", id ? `#${id}` : location.pathname);
    if (!id) return setDetail(null);
    const res = await fetch(`/api/projects/${id}`);
    setDetail(res.ok ? await res.json() : null);
  }, []);

  useEffect(() => {
    // 首次加载：列表 + 地址栏里记住的项目
    const timer = setTimeout(() => { refresh(); open(location.hash.slice(1)); }, 0);
    return () => clearTimeout(timer);
  }, [refresh, open]);

  async function generate(id: string) {
    setBusy(true); setSteps([]); setChars(0); setError("");
    let failure = "";
    try {
      const res = await fetch(`/api/projects/${id}/runs`, { method: "POST" });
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
          if (event === "step") { setSteps((s) => [...s, data.text]); setChars(0); }
          if (event === "delta") setChars((n) => n + data.length);
          if (event === "error") { failure = data.message; finished = true; }
          if (event === "done") finished = true;
        }
      }
      if (!finished) failure = "连接中断，稍后刷新查看结果";
    } catch (e) {
      failure = e instanceof Error ? e.message : "请求失败";
    }
    await open(id);
    setError(failure);
    setBusy(false);
    refresh();
  }

  async function create() {
    setBusy(true); setError("");
    const res = await fetch("/api/projects", { method: "POST", body: JSON.stringify({ prompt }) });
    const data = await res.json().catch(() => null);
    if (!res.ok) { setError(data?.error ?? "创建失败"); setBusy(false); return; }
    setPrompt("");
    await open(data.id);
    await generate(data.id);
  }

  const version = detail?.versions.at(-1);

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
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {detail && (
          <button className={button} disabled={busy} onClick={() => generate(detail.project.id)}>
            {busy ? "生成中…" : version ? "重新生成" : "开始生成"}
          </button>
        )}
      </aside>

      <section className="flex min-h-[70vh] flex-1 flex-col">
        {version ? (
          <>
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 text-sm">
              <span>版本 {version.seq}</span>
              <button className="text-teal-700" onClick={() => setShowCode(!showCode)}>{showCode ? "看预览" : "看代码"}</button>
            </div>
            {showCode
              ? <pre className="flex-1 overflow-auto p-4 text-xs">{version.html}</pre>
              : <iframe key={version.id} title="应用预览" className="w-full flex-1 bg-white text-black" sandbox="allow-scripts allow-forms allow-modals" srcDoc={withRuntime(version.html)} />}
          </>
        ) : (
          <p className="m-auto p-8 text-slate-500">{busy ? "正在生成，通常需要一到两分钟" : "生成的应用会显示在这里"}</p>
        )}
      </section>
    </main>
  );
}
