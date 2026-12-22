import { headers } from "next/headers";
import { fix, generate, modify } from "@/lib/agent/generate";
import { plan } from "@/lib/agent/plan";
import { getOwnerId } from "@/lib/auth";
import { getProject, MAX_PROMPT } from "@/lib/projects";
import { failRun, registerRun, saveVersion, startRun, succeedRun, unregisterRun, updateRunSteps, type RunKind } from "@/lib/runs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const data = getProject(ownerId, id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const kind: RunKind = body?.kind === "modify" ? "modify"
    : body?.kind === "fix" ? "fix"
      : body?.kind === "plan" ? "plan"
        : "generate";

  let prompt = "";
  let currentHtml = "";
  let planSteps: string[] | undefined;
  if (kind === "modify" || kind === "fix") {
    const raw = kind === "fix" ? body?.error : body?.prompt;
    prompt = typeof raw === "string" ? raw.trim() : "";
    if (!prompt || prompt.length > MAX_PROMPT) {
      const label = kind === "fix" ? "报错信息" : "修改要求";
      return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的${label}` }, { status: 400 });
    }
    const versions = data.versions as unknown as { id: string; html: string }[];
    const current = versions.find((v) => v.id === data.project.current_version_id) ?? versions.at(-1);
    if (!current) return Response.json({ error: "请先生成初版再修改" }, { status: 400 });
    currentHtml = current.html;
  } else {
    const first = data.messages.find((m) => m.role === "user");
    if (!first) return Response.json({ error: "项目没有需求内容" }, { status: 400 });
    prompt = String(first.content);
    if (kind === "generate" && Array.isArray(body?.plan)) {
      const cleanPlan: string[] = body.plan
        .filter((s: unknown): s is string => typeof s === "string")
        .map((s: string) => s.trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, 8);
      if (cleanPlan.length) {
        planSteps = cleanPlan;
        // 用户确认/编辑后的计划覆盖规划步骤，刷新后展示的是实际采用的计划
        const planRun = (data.runs as unknown as { id: string; kind: string; status: string }[])
          .filter((r) => r.kind === "plan" && r.status === "succeeded")
          .at(-1);
        if (planRun) updateRunSteps(planRun.id, cleanPlan);
      }
    }
  }

  const userMessage = kind === "modify" ? prompt : kind === "fix" ? `修复运行报错：${prompt}` : undefined;
  const runId = startRun(ownerId, id, kind, userMessage);
  if (!runId) return Response.json({ error: "上一个任务还在生成中，请稍候刷新" }, { status: 409 });
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const history = data.messages.map((m) => ({ role: String(m.role), content: String(m.content) }));
  const abortController = registerRun(runId);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const recordedSteps: string[] = [];
      // 浏览器断开后继续生成并保存，只是不再推送
      const emit = (event: string, payload: object) => {
        if (event === "step" && typeof (payload as { text?: unknown }).text === "string") {
          recordedSteps.push((payload as { text: string }).text);
          updateRunSteps(runId, recordedSteps);
        }
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)); } catch {}
      };
      try {
        emit("run", { id: runId });
        if (kind === "plan") {
          const steps = await plan({ prompt, ownerId, ip, runId, signal: abortController.signal }, emit);
          recordedSteps.splice(0, recordedSteps.length, ...steps);
          updateRunSteps(runId, steps);
          succeedRun(runId);
          emit("plan", { steps });
        } else {
          const html = kind === "modify"
            ? await modify({ instruction: prompt, html: currentHtml, history, ownerId, ip, runId, signal: abortController.signal }, emit)
            : kind === "fix"
              ? await fix({ error: prompt, html: currentHtml, history, ownerId, ip, runId, signal: abortController.signal }, emit)
              : await generate({ prompt, plan: planSteps, ownerId, ip, runId, signal: abortController.signal }, emit);
          const version = saveVersion(id, runId, html, kind === "generate" ? {} : { kind, instruction: prompt });
          emit("version", version);
        }
        emit("done", {});
      } catch (error) {
        const aborted = abortController.signal.aborted;
        const message = aborted ? "已停止生成" : error instanceof Error ? error.message : "生成失败";
        if (!aborted) console.error("run failed", runId, message);
        failRun(runId, message);
        emit("error", { message });
      } finally {
        unregisterRun(runId);
      }
      try { controller.close(); } catch {}
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}
