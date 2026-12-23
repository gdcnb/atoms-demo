import { headers } from "next/headers";
import { compileAcceptance, reviewAcceptance } from "@/lib/agent/acceptance";
import { repair } from "@/lib/agent/generate";
import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import {
  failRun,
  getCandidate,
  getCandidatesForRun,
  getOwnedRun,
  markCandidate,
  MAX_REPAIR_ATTEMPTS,
  registerRun,
  saveCandidate,
  setCandidateReport,
  unregisterRun,
  updateCandidateFlows,
} from "@/lib/runs";
import { failureSignature, reportFailureSummary, sanitizeVerificationReport } from "@/lib/verify/spec";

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

// 验收失败后的处理顺序：
// 1) 如果只是定位/断言/遮挡问题，先把验收流程按当前 HTML 重新绑定一次，不急着改应用；
// 2) 疑似验收器误判（verifier）或修完仍是同一失败签名，不反复改应用，转人工复核；
// 3) 确认是应用问题才带着具体失败现象修应用，产出下一个候选；
// 4) 连续失败 MAX_REPAIR_ATTEMPTS 次就结束任务，当前版本保持不变。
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
  const history = project.messages.map((m) => ({ role: String(m.role), content: String(m.content) }));
  const requirement = String(project.messages.find((m) => m.role === "user")?.content ?? "");
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const failureSummary = reportFailureSummary(report);
  const failed = report.checks.filter((c) => c.status === "failed");
  // 定位不到元素或界面断言没通过，都可能只是验收流程漏了“进入订单/埋点视图”这类操作；
  // 先做一次受保护的流程修正（原有断言一个都不能少或改），确认是应用问题才修应用
  const reviewable = failed.length > 0 && failed.every((c) => c.code === "target" || c.code === "assertion" || c.code === "overlay" || c.code === "verifier");

  // 候选上还没有失败报告 ⇒ 还没试过“先修验收流程”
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
      updateCandidateFlows(candidate.id, reviewed.flows);
      setCandidateReport(candidate.id, report);
      return sse((emit) => {
        emit("run", { id: runId });
        emit("step", { text: "正在检查验收流程是否漏了操作" });
        emit("candidate", {
          id: candidate.id,
          runId,
          kind: candidate.kind,
          html: candidate.html,
          flows: reviewed.flows,
          instruction: candidate.instruction,
          attempt: candidate.attempt,
          maxAttempts: MAX_REPAIR_ATTEMPTS,
          note: "验收流程已补充操作步骤/更新定位器，未改动应用；再次验收",
        });
        emit("done", { pending: true });
      });
    }
  }

  // 页面明明有同名可见控件却定位不到：疑似验收器/定位约束问题，不反复改应用，交给人工验证
  if (failed.some((c) => c.code === "verifier")) {
    markCandidate(candidate.id, "failed", report);
    const message = `疑似验收器定位误判，请手动在应用里验证；确认没问题后可关闭该项。${failureSummary}`.slice(0, 600);
    failRun(runId, message);
    return Response.json({ error: message, needsReview: true }, { status: 422 });
  }

  markCandidate(candidate.id, "failed", report);
  // 修复后仍是同一个失败签名：说明没打到根因，停止继续改应用，转为人工复核
  const previousReport = getCandidatesForRun(runId)
    .filter((c) => c.id !== candidate.id && c.report && !c.report.ok)
    .at(-1)?.report ?? null;
  if (candidate.attempt > 0 && previousReport && failureSignature(previousReport) === failureSignature(report)) {
    const message = `自动验收连续 ${candidate.attempt + 1} 次未通过，修复后仍是相同的失败，可能不是应用问题，请手动验证并关闭误报项或继续反馈。${failureSummary}`.slice(0, 600);
    failRun(runId, message);
    return Response.json({ error: message, needsReview: true }, { status: 422 });
  }
  if (candidate.attempt >= MAX_REPAIR_ATTEMPTS) {
    const message = `自动验收连续 ${candidate.attempt + 1} 次未通过，已保留当前版本。${failureSummary}`.slice(0, 600);
    failRun(runId, message);
    return Response.json({ error: message, final: true }, { status: 422 });
  }

  const abortController = registerRun(runId);
  return sse(async (emit) => {
    try {
      emit("run", { id: runId });
      const html = await repair({
        error: failureSummary,
        html: candidate.html,
        history,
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
        html,
        ownerId,
        ip,
        runId,
        signal: abortController.signal,
        onStep: (text) => emit("step", { text }),
      });
      const next = saveCandidate({
        runId,
        projectId: run.project_id,
        kind: candidate.kind,
        html,
        instruction: candidate.instruction,
        flows: compiled.flows,
        attempt: candidate.attempt + 1,
      });
      emit("candidate", {
        id: next.id,
        runId,
        kind: next.kind,
        html: next.html,
        flows: next.flows,
        instruction: next.instruction,
        attempt: next.attempt,
        maxAttempts: MAX_REPAIR_ATTEMPTS,
        ...(compiled.note ? { note: compiled.note } : {}),
      });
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
