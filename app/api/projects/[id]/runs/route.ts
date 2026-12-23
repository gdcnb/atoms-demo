import { headers } from "next/headers";
import { compileAcceptance, removedFlowSummary } from "@/lib/agent/acceptance";
import { fix, generate, modify } from "@/lib/agent/generate";
import { plan, type PlanStep } from "@/lib/agent/plan";
import { getOwnerId } from "@/lib/auth";
import { getProject, MAX_PROMPT } from "@/lib/projects";
import {
  failRun,
  getCurrentVersionFlows,
  MAX_REPAIR_ATTEMPTS,
  registerRun,
  saveCandidate,
  startRun,
  succeedRun,
  unregisterRun,
  updateRunSteps,
  type RunKind,
} from "@/lib/runs";

type RunStep = PlanStep & { status?: "pending" | "running" | "success" | "failed" | "retrying" };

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
  let planSteps: PlanStep[] | undefined;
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
      // 兼容字符串与对象两种计划格式
      const rawPlan: unknown[] = body.plan;
      const cleanPlan: PlanStep[] = rawPlan
        .filter((s: unknown): s is string | PlanStep => typeof s === "string" || (typeof s === "object" && s !== null))
        .map((s) => typeof s === "string"
          ? { title: s.trim().slice(0, 300) }
          : { title: String(s.title ?? "").trim().slice(0, 300), criteria: String(s.criteria ?? "").trim().slice(0, 300) || undefined })
        .filter((s) => Boolean(s.title))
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
      // generate 的 run.steps 存计划步骤对象（含每步状态），其余 kind 存过程文本
      const runSteps: RunStep[] = (planSteps ?? []).map((s) => ({ ...s, status: "pending" }));
      if (kind === "generate" && runSteps.length) updateRunSteps(runId, runSteps);
      const persistRunSteps = () => { if (kind === "generate" && runSteps.length) updateRunSteps(runId, runSteps); };
      // 浏览器断开后继续生成并保存，只是不再推送
      const emit = (event: string, payload: object) => {
        if (event === "step" && typeof (payload as { text?: unknown }).text === "string") {
          recordedSteps.push((payload as { text: string }).text);
          if (kind !== "generate") updateRunSteps(runId, recordedSteps);
        }
        if (event === "step_progress" && typeof (payload as { index?: unknown }).index === "number") {
          const index = (payload as { index: number }).index;
          runSteps.forEach((s, i) => {
            if (s.status !== "failed") s.status = i < index ? "success" : i === index ? "running" : "pending";
          });
          persistRunSteps();
        }
        if (event === "step_failed" && typeof (payload as { index?: unknown }).index === "number") {
          const index = (payload as { index: number }).index;
          if (runSteps[index]) runSteps[index].status = "failed";
          persistRunSteps();
        }
        if (event === "step_retrying" && typeof (payload as { index?: unknown }).index === "number") {
          const index = (payload as { index: number }).index;
          if (runSteps[index]) runSteps[index].status = "retrying";
          persistRunSteps();
        }
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)); } catch {}
      };
      try {
        emit("run", { id: runId });
        if (kind === "plan") {
          const steps = await plan({ prompt, ownerId, ip, runId, signal: abortController.signal }, emit);
          updateRunSteps(runId, steps);
          succeedRun(runId);
          emit("plan", { steps });
        } else {
          const html = kind === "modify"
            ? await modify({ instruction: prompt, html: currentHtml, history, ownerId, ip, runId, signal: abortController.signal }, emit)
            : kind === "fix"
              ? await fix({ error: prompt, html: currentHtml, history, ownerId, ip, runId, signal: abortController.signal }, emit)
              : await generate({ prompt, plan: planSteps, ownerId, ip, runId, signal: abortController.signal }, emit);
          if (kind === "generate") {
            runSteps.forEach((s) => { s.status = "success"; });
            persistRunSteps();
          }
          // 静态检查通过只产生候选；客户端在浏览器里验收通过后，才由 accept 接口保存为版本
          const previousFlows = kind === "generate" ? [] : getCurrentVersionFlows(id);
          const initialPrompt = data.messages.find((m) => m.role === "user")?.content;
          const compiled = await compileAcceptance({
            mode: kind,
            requirement: String(initialPrompt ?? prompt),
            instruction: kind === "generate" ? prompt : prompt,
            plan: planSteps,
            previousFlows,
            html,
            ownerId,
            ip,
            runId,
            signal: abortController.signal,
            onStep: (text) => emit("step", { text }),
          });
          const candidate = saveCandidate({
            runId,
            projectId: id,
            kind,
            html,
            instruction: kind === "generate" ? "" : prompt,
            flows: compiled.flows,
            attempt: 0,
          });
          const note = [compiled.note, removedFlowSummary(compiled.removed)].filter(Boolean).join("；");
          emit("candidate", {
            id: candidate.id,
            runId,
            kind,
            html: candidate.html,
            flows: candidate.flows,
            instruction: candidate.instruction,
            attempt: 0,
            maxAttempts: MAX_REPAIR_ATTEMPTS,
            ...(note ? { note } : {}),
          });
        }
        emit("done", {});
      } catch (error) {
        const aborted = abortController.signal.aborted;
        const message = aborted ? "已停止生成" : error instanceof Error ? error.message : "生成失败";
        if (!aborted) console.error("run failed", runId, message);
        // 最终失败：进行中的步骤（含重试中）落定为失败，刷新后状态可还原
        runSteps.forEach((s) => { if (s.status === "retrying" || s.status === "running") s.status = "failed"; });
        persistRunSteps();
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
