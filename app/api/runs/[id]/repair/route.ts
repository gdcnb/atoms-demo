import { headers } from "next/headers";
import { compileAcceptance } from "@/lib/agent/acceptance";
import { buildAttemptLedger, formatConditionContext, formatDirectModificationContext } from "@/lib/agent/context";
import { ensureDesignBase, hasDesignBase, stripDesignBase } from "@/lib/agent/designBase";
import { diagnoseFailure, repair } from "@/lib/agent/generate";
import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import {
  failRun,
  getCandidate,
  getFeedbackCondition,
  getOwnedRun,
  getVersionChecks,
  markCandidate,
  MAX_REPAIR_ATTEMPTS,
  registerRun,
  saveCandidate,
  setCandidateOutcome,
  unregisterRun,
  type CandidateRecord,
  type FeedbackCondition,
} from "@/lib/runs";
import {
  conditionProgress,
  isUsabilityCheck,
  reportFailureSummary,
  sanitizeVerificationReport,
  slimReportForClient,
  type AcceptanceFlow,
  type VerificationReport,
} from "@/lib/verify/spec";

const encoder = new TextEncoder();

function sse(handler: (emit: (event: string, payload: object) => void) => Promise<void> | void) {
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: string, payload: object) => {
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)); } catch {}
      };
      try {
        await handler(emit);
      } catch (error) {
        emit("error", { message: error instanceof Error ? error.message : "修复失败" });
      }
      try { controller.close(); } catch {}
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

type EmittableCandidate = {
  id: string; kind: CandidateRecord["kind"]; html: string; flows: AcceptanceFlow[]; instruction: string; attempt: number;
  run_id?: string; runId?: string;
};

function emitCandidate(
  emit: (event: string, payload: object) => void,
  candidate: EmittableCandidate,
  condition: FeedbackCondition | null,
  baseReport: VerificationReport | null,
  note?: string,
) {
  emit("candidate", {
    id: candidate.id,
    runId: candidate.run_id ?? candidate.runId,
    kind: candidate.kind,
    html: candidate.html,
    flows: candidate.flows,
    instruction: candidate.instruction,
    attempt: candidate.attempt,
    maxAttempts: MAX_REPAIR_ATTEMPTS,
    ...(condition ? { conditionId: condition.id } : {}),
    ...(baseReport ? { baseReport: slimReportForClient(baseReport) } : {}),
    ...(note ? { note } : {}),
  });
}

// 只有确认页面不可用（open / existing-data 失败）才触发自动修复重试。
// 流程断言、回归、目标条件等自动验证问题只作为人工回归参考，不会进入这里改应用。
// 候选 1 单独诊断后重写组件 → 候选 2 换实现并切增强模型 → 达到上限后停止并保留人工验证兜底。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.status !== "running" || run.kind === "plan") {
    return Response.json({ error: "任务已结束，不能再修复" }, { status: 409 });
  }

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  if (candidate.status !== "pending") return Response.json({ error: "候选版本已处理，请刷新" }, { status: 409 });
  const report = sanitizeVerificationReport(body?.report);
  if (!report || report.ok) return Response.json({ error: "需要一份未通过的验收结果" }, { status: 400 });

  const usabilityFailed = report.checks.filter((check) => isUsabilityCheck(check) && check.status === "failed" && !check.waived);
  if (!usabilityFailed.length) {
    return Response.json({ error: "页面可用，自动验证问题仅作为人工回归参考，不自动修改应用" }, { status: 422 });
  }

  const project = getProject(ownerId, run.project_id);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });
  const condition: FeedbackCondition | null = candidate.condition_id ? (getFeedbackCondition(candidate.condition_id) ?? null) : null;
  const baseReport = candidate.base_version_id ? (getVersionChecks(candidate.base_version_id).report ?? null) : null;
  const conditionFlows = condition?.mode === "condition" ? condition.flows : [];
  const relevantReport: VerificationReport = { ...report, checks: usabilityFailed };
  const failureSummary = reportFailureSummary(relevantReport);
  const history = project.messages.map((m) => ({ role: String(m.role), content: String(m.content) }));
  const requirement = String(project.messages.find((m) => m.role === "user")?.content ?? "");
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";

  markCandidate(candidate.id, "failed", report);
  setCandidateOutcome(candidate.id, "未保存（页面不可用）");
  if (candidate.attempt >= MAX_REPAIR_ATTEMPTS) {
    const ledger = buildAttemptLedger(run.project_id, { limit: 3 });
    const tried = ledger
      ? ledger.split("\n").filter((line) => line.startsWith("尝试")).map((line) => line.split("｜").slice(0, 4).join("｜")).slice(-3).join("；")
      : "";
    const message = `页面确认不可用，已尝试 ${candidate.attempt + 1} 次仍未生成可用版本，当前版本保持不变。可点击「人工验证并保存」保留当前候选并手动走查。${tried ? `已尝试：${tried}。` : ""}${failureSummary}`.slice(0, 1200);
    failRun(runId, message);
    return Response.json({ error: message, final: true }, { status: 422 });
  }

  const nextAttempt = candidate.attempt + 1;
  const strategy = nextAttempt === 1 ? "rediagnose-rewrite" as const : "alternative-implementation" as const;
  const abortController = registerRun(runId);
  return sse(async (emit) => {
    try {
      emit("run", { id: runId });
      const condProgress = condition && condition.mode === "condition" ? conditionProgress(conditionFlows, report) : null;
      const conditionContext = condition
        ? condition.mode === "direct"
          ? formatDirectModificationContext(condition.instruction, condition.direct_summary)
          : formatConditionContext({
            flows: conditionFlows,
            currentPassed: condProgress?.passed ?? null,
            currentTotal: condProgress?.total ?? null,
          })
        : undefined;
      let diagnosis = candidate.diagnosis || undefined;
      if (nextAttempt === 1) {
        const ledger = buildAttemptLedger(run.project_id, { limit: 4 });
        const diag = await diagnoseFailure({
          error: failureSummary,
          html: candidate.html,
          history,
          plan: undefined,
          condition: conditionContext,
          ledger,
          ownerId,
          ip,
          runId,
          signal: abortController.signal,
        }, emit);
        diagnosis = diag.diagnosis;
        emit("step", { text: "页面不可用的根因诊断完成，按诊断重写相关组件" });
      }
      const ledgerForRepair = buildAttemptLedger(run.project_id, { limit: 5 });
      const produced = await repair({
        error: failureSummary,
        html: candidate.html,
        history,
        condition: conditionContext,
        ledger: ledgerForRepair,
        diagnosis,
        strategy,
        tier: strategy === "alternative-implementation" ? "strong" : "default",
        ownerId,
        ip,
        runId,
        signal: abortController.signal,
      }, emit);
      const compiled = await compileAcceptance({
        mode: "fix",
        requirement,
        instruction: failureSummary,
        previousFlows: candidate.flows,
        html: stripDesignBase(produced.html),
        ownerId,
        ip,
        runId,
        signal: abortController.signal,
        onStep: (text) => emit("step", { text }),
      });
      const conditionIds = new Set(conditionFlows.map((flow) => flow.id));
      const flows: AcceptanceFlow[] = compiled.flows.map((flow) => conditionIds.has(flow.id) ? { ...flow, source: "requested" as const } : flow);
      for (const flow of conditionFlows) {
        if (!flows.some((item) => item.id === flow.id)) flows.push({ ...flow, source: "requested" as const });
      }
      // 用户在修复生成期间选择人工验证时，任务已中止并保存了上一个候选，不能再写入新候选
      if (abortController.signal.aborted) throw new Error("已停止生成");
      const next = saveCandidate({
        runId,
        projectId: run.project_id,
        kind: candidate.kind,
        html: hasDesignBase(candidate.html) ? ensureDesignBase(produced.html) : produced.html,
        instruction: candidate.instruction,
        flows,
        attempt: nextAttempt,
        baseVersionId: candidate.base_version_id ?? null,
        parentCandidateId: candidate.id,
        conditionId: candidate.condition_id ?? null,
        model: produced.model,
        tier: produced.tier,
        strategy: produced.strategy,
        diagnosis: diagnosis ?? produced.diagnosis ?? null,
        spec: candidate.spec ?? null,
      });
      emitCandidate(emit, next, condition, baseReport, compiled.note);
      emit("done", { pending: true });
    } catch (error) {
      const aborted = abortController.signal.aborted;
      const message = aborted ? "已停止生成" : error instanceof Error ? error.message : "修复失败";
      if (!aborted) console.error("repair failed", runId, message);
      failRun(runId, message);
      emit("error", { message });
    } finally {
      unregisterRun(runId);
    }
  });
}
