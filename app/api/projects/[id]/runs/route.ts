import { headers } from "next/headers";
import { generate } from "@/lib/agent/generate";
import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import { failRun, saveVersion, startRun } from "@/lib/runs";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const data = getProject(ownerId, id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  const first = data.messages.find((m) => m.role === "user");
  if (!first) return Response.json({ error: "项目没有需求内容" }, { status: 400 });
  const runId = startRun(ownerId, id);
  if (!runId) return Response.json({ error: "上一个任务还在生成中，请稍候刷新" }, { status: 409 });
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // 浏览器断开后继续生成并保存，只是不再推送
      const emit = (event: string, payload: object) => {
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)); } catch {}
      };
      try {
        emit("run", { id: runId });
        const html = await generate({ prompt: String(first.content), ownerId, ip, runId }, emit);
        saveVersion(id, runId, html);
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
