import { headers } from "next/headers";
import { compileAcceptance, removedFlowSummary } from "@/lib/agent/acceptance";
import { buildAttemptLedger, buildDraftContext, formatConditionContext, formatDirectModificationContext } from "@/lib/agent/context";
import { ensureDesignBase, hasDesignBase, stripDesignBase } from "@/lib/agent/designBase";
import { fix, generate, modify } from "@/lib/agent/generate";
import { plan, type PlanStep } from "@/lib/agent/plan";
import { buildGenerationSpec, type GenerationSpec } from "@/lib/agent/spec";
import { getOwnerId } from "@/lib/auth";
import { getProject, MAX_PROMPT } from "@/lib/projects";
import {
  failRun,
  getCurrentVersionFlows,
  getFeedbackCondition,
  getFeedbackConditionByRun,
  getOwnedRun,
  getVersionChecks,
  getWorkingDraft,
  MAX_REPAIR_ATTEMPTS,
  registerRun,
  saveCandidate,
  startRun,
  succeedRun,
  unregisterRun,
  updateRunSteps,
  type FeedbackCondition,
  type RunKind,
} from "@/lib/runs";
import { slimReportForClient, type AcceptanceFlow } from "@/lib/verify/spec";

type RunStep = PlanStep & { status?: "pending" | "running" | "success" | "failed" | "retrying" };

function planText(data: ReturnType<typeof getProject>): string | undefined {
  type PlanRun = { kind: string; status: string; steps?: { title: string; criteria?: string }[] };
  const runs = (data?.runs ?? []) as unknown as PlanRun[];
  const latest = runs.filter((r) => r.kind === "plan" && r.status === "succeeded").at(-1);
  const steps = latest?.steps ?? [];
  const lines = steps.map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `（验收标准：${s.criteria}）` : ""}`);
  return lines.length ? lines.join("\n") : undefined;
}

function mergeFlows(base: AcceptanceFlow[], extra: AcceptanceFlow[]): AcceptanceFlow[] {
  const seen = new Set(base.map((flow) => flow.id));
  return [...base, ...extra.filter((flow) => !seen.has(flow.id))];
}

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
  const current = getCurrentVersion(data);
  const currentHtml = current?.html ?? "";
  let planSteps: PlanStep[] | undefined;
  let continueRunId = "";
  let condition: FeedbackCondition | null = null;
  let editHtml = currentHtml;
  let draftNote = "";
  let baseCandidateId: string | null = null;

  if (kind === "modify" || kind === "fix") {
    const raw = kind === "fix" ? body?.error : body?.prompt;
    prompt = typeof raw === "string" ? raw.trim() : "";
    if (!current) return Response.json({ error: "请先生成初版再修改" }, { status: 400 });
    if (kind === "modify" && typeof body?.continueRunId === "string" && body.continueRunId) {
      continueRunId = body.continueRunId;
      const owned = getOwnedRun(ownerId, continueRunId);
      if (!owned || owned.project_id !== id || owned.kind !== "modify" || owned.status !== "running") {
        return Response.json({ error: "待修改的任务已结束或不存在，请重新发送反馈" }, { status: 409 });
      }
      const conditionId = typeof body?.conditionId === "string" ? body.conditionId : "";
      condition = conditionId ? getFeedbackCondition(conditionId) ?? null : getFeedbackConditionByRun(continueRunId) ?? null;
      if (!condition || condition.run_id !== continueRunId) {
        return Response.json({ error: "当前版本的问题尚未确认，请重新发送反馈" }, { status: 409 });
      }
      if (!prompt) prompt = condition.instruction.slice(0, MAX_PROMPT);
      if (!prompt || prompt.length > MAX_PROMPT) return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的修改要求` }, { status: 400 });
      // 有未验证完的草稿时，下一轮默认基于草稿继续修改；已保存版本保持不变
      const draft = getWorkingDraft(id, current.id);
      if (draft) {
        editHtml = draft.html;
        baseCandidateId = draft.id;
        draftNote = buildDraftContext(current.html, draft.html, draft.instruction);
      }
    } else {
      if (!prompt || prompt.length > MAX_PROMPT) {
        const label = kind === "fix" ? "报错信息" : "修改要求";
        return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的${label}` }, { status: 400 });
      }
      if (kind === "fix") {
        const draft = getWorkingDraft(id, current.id);
        if (draft) {
          editHtml = draft.html;
          draftNote = buildDraftContext(current.html, draft.html, draft.instruction);
        }
      }
    }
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
  const runId = continueRunId || startRun(ownerId, id, kind, userMessage);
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
          const conditionFlows = condition?.mode === "condition" ? condition.flows : [];
          const conditionContext = condition
            ? condition.mode === "direct"
              ? formatDirectModificationContext(prompt, condition.direct_summary)
              : formatConditionContext({ flows: conditionFlows })
            : undefined;
          if (condition?.mode === "direct") {
            emit("step", { text: "无法自动生成核对条件，直接按你的描述修改（保留已有功能回归检查）" });
          }
          const ledger = kind === "modify" && condition ? buildAttemptLedger(id, { limit: 5 }) : undefined;
          const recentPlan = kind === "modify" ? planText(data) : undefined;
          let generationSpec: GenerationSpec | null = null;
          if (kind === "generate") {
            generationSpec = await buildGenerationSpec({
              prompt, plan: planSteps, ownerId, ip, runId, signal: abortController.signal,
            }, emit);
          }
          const produced = kind === "modify"
            ? await modify({
              instruction: prompt, html: editHtml, history, plan: recentPlan,
              condition: conditionContext, ledger, draftNote,
              baseVersionSeq: current?.seq ?? null,
              ownerId, ip, runId, signal: abortController.signal,
            }, emit)
            : kind === "fix"
              ? await fix({
                error: prompt, html: editHtml, history, plan: recentPlan, draftNote,
                ownerId, ip, runId, signal: abortController.signal,
              }, emit)
              : await generate({ prompt, plan: planSteps, spec: generationSpec, ownerId, ip, runId, signal: abortController.signal }, emit);
          const rawHtml = produced.html;
          if (kind === "generate") {
            runSteps.forEach((s) => { s.status = "success"; });
            persistRunSteps();
          }
          // 静态检查通过只产生候选；客户端在浏览器里验收通过后，才由 accept 接口保存为版本
          const previousVersionFlows = kind === "generate" ? [] : (current ? getVersionChecks(current.id).flows : getCurrentVersionFlows(id));
          const previousFlows = kind === "modify" ? mergeFlows(previousVersionFlows, conditionFlows) : previousVersionFlows;
          const initialPrompt = data.messages.find((m) => m.role === "user")?.content;
          const compiled = await compileAcceptance({
            mode: kind,
            requirement: String(initialPrompt ?? prompt),
            instruction: kind === "generate" ? prompt : prompt,
            plan: planSteps,
            previousFlows,
            html: stripDesignBase(rawHtml),
            spec: kind === "generate" ? generationSpec ?? undefined : undefined,
            ownerId,
            ip,
            runId,
            signal: abortController.signal,
            onStep: (text) => emit("step", { text }),
          });
          const conditionIds = new Set(conditionFlows.map((flow) => flow.id));
          let flows: AcceptanceFlow[] = compiled.flows.map((flow) => {
            if (conditionIds.has(flow.id)) return { ...flow, source: "requested" as const };
            return flow;
          });
          // 反馈条件断言冻结：编译结果若漏掉条件流程，补回原条件流程，保证评估条件不被放宽/删除
          for (const flow of conditionFlows) {
            if (!flows.some((item) => item.id === flow.id)) flows.push({ ...flow, source: "requested" as const });
          }
          if (flows.length > 10) flows = flows.slice(0, 10);
          // 新生成强制带视觉交互基座；修改/修复仅在源 HTML 已有基座时保持（历史旧版本不回填）
          const shouldHaveBase = kind === "generate" || hasDesignBase(editHtml);
          const html = shouldHaveBase ? ensureDesignBase(rawHtml) : rawHtml;
          const candidate = saveCandidate({
            runId,
            projectId: id,
            kind,
            html,
            instruction: kind === "generate" ? "" : prompt,
            flows,
            attempt: 0,
            baseVersionId: kind === "generate" ? null : (current?.id ?? null),
            parentCandidateId: baseCandidateId,
            conditionId: condition?.id ?? null,
            model: produced.model,
            tier: produced.tier,
            strategy: produced.strategy,
            diagnosis: produced.diagnosis || null,
            spec: generationSpec ? JSON.stringify(generationSpec) : null,
          });
          const note = [
            compiled.note,
            removedFlowSummary(compiled.removed),
            compiled.warnings?.length ? `自动验证流程提示：${compiled.warnings.join("；")}` : "",
          ].filter(Boolean).join("；");
          const baseReport = current ? slimReportForClient(getVersionChecks(current.id).report) : null;
          emit("candidate", {
            id: candidate.id,
            runId,
            kind,
            html: candidate.html,
            flows: candidate.flows,
            instruction: candidate.instruction,
            attempt: 0,
            maxAttempts: MAX_REPAIR_ATTEMPTS,
            ...(condition ? { conditionId: condition.id } : {}),
            ...(baseReport ? { baseReport } : {}),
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

function getCurrentVersion(data: NonNullable<ReturnType<typeof getProject>>) {
  const versions = data.versions as unknown as { id: string; seq: number; html: string }[];
  return versions.find((v) => v.id === data.project.current_version_id) ?? versions.at(-1) ?? null;
}
