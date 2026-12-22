import { headers } from "next/headers";
import { generate, modify } from "@/lib/agent/generate";
import { getOwnerId } from "@/lib/auth";
import { getProject, MAX_PROMPT } from "@/lib/projects";
import { addMessage, failRun, saveVersion, startRun } from "@/lib/runs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const data = getProject(ownerId, id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const kind = body?.kind === "modify" ? "modify" : "generate";

  let prompt = "";
  let currentHtml = "";
  if (kind === "modify") {
    prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > MAX_PROMPT) {
      return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的修改要求` }, { status: 400 });
    }
    const versions = data.versions as unknown as { id: string; html: string }[];
    const current = versions.find((v) => v.id === data.project.current_version_id) ?? versions.at(-1);
    if (!current) return Response.json({ error: "请先生成初版再修改" }, { status: 400 });
    currentHtml = current.html;
  } else {
    const first = data.messages.find((m) => m.role === "user");
    if (!first) return Response.json({ error: "项目没有需求内容" }, { status: 400 });
    prompt = String(first.content);
  }

  const runId = startRun(ownerId, id, kind);
  if (!runId) return Response.json({ error: "上一个任务还在生成中，请稍候刷新" }, { status: 409 });
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const history = data.messages.map((m) => ({ role: String(m.role), content: String(m.content) }));
  if (kind === "modify") addMessage(id, "user", prompt);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // 浏览器断开后继续生成并保存，只是不再推送
      const emit = (event: string, payload: object) => {
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)); } catch {}
      };
      try {
        emit("run", { id: runId });
        const html = kind === "modify"
          ? await modify({ instruction: prompt, html: currentHtml, history, ownerId, ip, runId }, emit)
          : await generate({ prompt, ownerId, ip, runId }, emit);
        const version = saveVersion(id, runId, html, kind === "modify" ? { kind, instruction: prompt } : {});
        emit("version", version);
        emit("done", {});
      } catch (error) {
        const message = error instanceof Error ? error.message : "生成失败";
        console.error("run failed", runId, message);
        failRun(runId, message);
        emit("error", { message });
      }
      try { controller.close(); } catch {}
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}
