import { headers } from "next/headers";
import { compileAcceptance, reviewAcceptance } from "@/lib/agent/acceptance";
import { buildAttemptLedger, conditionFailureSummary, formatConditionContext, formatDirectModificationContext } from "@/lib/agent/context";
import { diagnoseFailure, repair } from "@/lib/agent/generate";
import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import {
  failRun,
  getCandidate,
  getCandidatesForRun,
  getFeedbackCondition,
  getOwnedRun,
  getVersionChecks,
  markCandidate,
  MAX_REPAIR_ATTEMPTS,
  registerRun,
  saveCandidate,
  setCandidateOutcome,
  setCandidateReport,
  unregisterRun,
  updateCandidateFlows,
  type CandidateRecord,
  type FeedbackCondition,
} from "@/lib/runs";
import {
  conditionProgress,
  failureSignature,
  markHistoricalFailures,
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
    ...(condition ? {
      conditionId: condition.id,
      baselinePassed: condition.baseline_passed,
      baselineTotal: condition.baseline_total,
    } : {}),
    ...(baseReport ? { baseReport: slimReportForClient(baseReport) } : {}),
    ...(note ? { note } : {}),
  });
}

// 验收失败后的处理：只聚焦本次反馈条件与新增破坏；历史遗留失败不触发修复
// 候选 0 默认补丁 → 候选 1 单独诊断后重写组件 → 候选 2 换实现并切增强模型 → 停止说明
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

  const project = getProject(ownerId, run.project_id);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });
  const condition: FeedbackCondition | null = candidate.condition_id ? (getFeedbackCondition(candidate.condition_id) ?? null) : null;
  const baseReport = candidate.base_version_id ? (getVersionChecks(candidate.base_version_id).report ?? null) : null;
  const conditionFlows = condition?.mode === "condition" ? condition.flows : [];
  const annotated = markHistoricalFailures(report, baseReport);
  const relevantFailed = annotated.checks.filter((check) => check.status === "failed" && !check.waived && !check.historical);
  if (!relevantFailed.length) {
    // 只有历史遗留失败（或没有真正失败项）时不修复应用，交回客户端按是否改善决定保存/丢弃
    const message = "本次没有发现需要修复的新问题或目标条件失败，已保留当前版本。";
    failRun(runId, message);
    return Response.json({ error: message, noRelevantFailure: true }, { status: 422 });
  }
  const relevantReport: VerificationReport = { ...annotated, checks: relevantFailed };
  const failureSummary = reportFailureSummary(relevantReport);
  const history = project.messages.map((m) => ({ role: String(m.role), content: String(m.content) }));
  const requirement = String(project.messages.find((m) => m.role === "user")?.content ?? "");
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";

  const reviewable = relevantFailed.every((c) => c.code === "target" || c.code === "assertion" || c.code === "overlay" || c.code === "verifier");
  // 受保护的流程修正：只允许补操作/改定位器，不能改断言；已修过（candidate.report 存在）则跳过
  if (reviewable && !candidate.report) {
    const controller = registerRun(runId);
    let reviewed: Awaited<ReturnType<typeof reviewAcceptance>> | null = null;
    try {
      const result = await reviewAcceptance({
        mode: "fix",
        requirement,
        instruction: failureSummary,
        previousFlows: candidate.flows,
        html: candidate.html,
        ownerId,
        ip,
        runId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted && result.compiled && result.changed) reviewed = result;
    } catch (error) {
      if (controller.signal.aborted) {
        failRun(runId, "已停止生成");
        return Response.json({ error: "已停止生成" }, { status: 409 });
      }
      console.warn("acceptance review failed", runId, error instanceof Error ? error.message : error);
    } finally {
      unregisterRun(runId);
    }
    if (reviewed) {
      const conditionIds = new Set(conditionFlows.map((flow) => flow.id));
      const flows: AcceptanceFlow[] = reviewed.flows.map((flow) => conditionIds.has(flow.id) ? { ...flow, source: "requested" as const } : flow);
      updateCandidateFlows(candidate.id, flows);
      setCandidateReport(candidate.id, report);
      return sse((emit) => {
        emit("run", { id: runId });
        emit("step", { text: "正在检查验收流程是否漏了操作" });
        emitCandidate(emit, { ...candidate, flows }, condition, baseReport, "验收流程已补充操作步骤/更新定位器，未改动应用；再次验收");
        emit("done", { pending: true });
      });
    }
  }

  // 页面明明有同名可见控件却定位不到：疑似验收器/定位约束问题，不反复改应用，交给人工验证
  if (relevantFailed.some((c) => c.code === "verifier")) {
    markCandidate(candidate.id, "failed", report);
    setCandidateOutcome(candidate.id, "未保存");
    const message = `疑似验收器定位误判，请手动在应用里验证；确认没问题后可关闭该项。${failureSummary}`.slice(0, 600);
    failRun(runId, message);
    return Response.json({ error: message, needsReview: true }, { status: 422 });
  }

  markCandidate(candidate.id, "failed", report);
  setCandidateOutcome(candidate.id, "未保存");
  if (candidate.attempt >= MAX_REPAIR_ATTEMPTS) {
    const earlierReports = getCandidatesForRun(runId)
      .filter((item) => item.id !== candidate.id && item.report && !item.report.ok)
      .map((item) => item.report as VerificationReport);
    const sameFailure = earlierReports.some((previous) => failureSignature(previous) === failureSignature(report));
    const ledger = buildAttemptLedger(run.project_id, { limit: 3 });
    const conditionLine = condition && condition.mode === "condition"
      ? `目标条件满足 ${conditionProgress(conditionFlows, report).passed}/${conditionProgress(conditionFlows, report).total} 项（修改前 ${condition.baseline_passed}/${condition.baseline_total}）。`
      : "";
    const tried = ledger
      ? ledger.split("\n").filter((line) => line.startsWith("尝试")).map((line) => line.split("｜").slice(0, 4).join("｜")).slice(-3).join("；")
      : "";
    const message = `自动验收连续 ${candidate.attempt + 1} 次未通过，已保留当前版本。可点击「人工验证并保存」保留当前候选并手动走查。${sameFailure ? "修复后仍是相同的失败，可能不是应用问题，请手动验证并关闭误报项或继续反馈。" : ""}${conditionLine}${tried ? `已尝试：${tried}。` : ""}${failureSummary}${condition?.mode === "condition" ? "如仍无法确认，请手动验证并关闭误报项，或补充具体现象。" : ""}`.slice(0, 1200);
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
            baselinePassed: condition.baseline_passed,
            baselineTotal: condition.baseline_total,
            currentPassed: condProgress?.passed ?? null,
            currentTotal: condProgress?.total ?? null,
            failureSummary: conditionFailureSummary(relevantReport, conditionFlows, 700),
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
        emit("step", { text: "根因诊断完成，按诊断重写相关组件" });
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
        html: produced.html,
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
        html: produced.html,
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
