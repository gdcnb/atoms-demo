import { headers } from "next/headers";
import { suggestRecoveryActions } from "@/lib/agent/acceptance";
import { getOwnerId } from "@/lib/auth";
import { getCandidate, getOwnedRun, registerRun, unregisterRun } from "@/lib/runs";
import { MAX_STEPS, normalizeStep, type AcceptanceFlow } from "@/lib/verify/spec";

// 运行时观察-恢复：流程在某一步失败后，根据失败现场和当前可见页面状态，
// 只生成插入到失败步骤之前的少量中间操作；断言保持冻结，不允许在这里修改或放宽。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.status !== "running" || run.kind === "plan") {
    return Response.json({ error: "任务已结束，不能恢复验收流程" }, { status: 409 });
  }
  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  // 允许传入已经插入过恢复动作的运行时流程（可能比编译上限略长），逐步校验结构即可。
  const rawFlow = body?.flow && typeof body.flow === "object" ? (body.flow as Record<string, unknown>) : null;
  const rawSteps = Array.isArray(rawFlow?.steps) ? rawFlow.steps : [];
  if (!rawFlow || !rawSteps.length || rawSteps.length > MAX_STEPS + 6) {
    return Response.json({ error: "验收流程格式不正确" }, { status: 400 });
  }
  const steps = rawSteps.map((item) => normalizeStep(item));
  if (steps.some((step) => !step)) return Response.json({ error: "验收流程包含不合法的步骤" }, { status: 400 });
  const flow: AcceptanceFlow = {
    id: typeof rawFlow.id === "string" && rawFlow.id.trim() ? rawFlow.id.trim().slice(0, 40) : "runtime-flow",
    title: typeof rawFlow.title === "string" && rawFlow.title.trim() ? rawFlow.title.trim().slice(0, 80) : "验收流程",
    steps: steps.filter((step): step is NonNullable<typeof step> => Boolean(step)),
    ...(rawFlow.viewport === "mobile" ? { viewport: "mobile" as const } : {}),
  };
  const rawFailure = body?.failure && typeof body.failure === "object" ? (body.failure as Record<string, unknown>) : {};
  const failedStepIndex = typeof rawFailure.failedStepIndex === "number" && Number.isFinite(rawFailure.failedStepIndex)
    ? Math.max(0, Math.round(rawFailure.failedStepIndex))
    : -1;
  if (failedStepIndex < 0 || failedStepIndex >= flow.steps.length) {
    return Response.json({ error: "失败步骤位置不合法" }, { status: 400 });
  }
  const failureDetail = typeof rawFailure.detail === "string" ? rawFailure.detail.slice(0, 1200) : undefined;
  const failureCode = typeof rawFailure.code === "string" ? rawFailure.code.slice(0, 40) : undefined;
  const pageStateRaw = rawFailure.pageState && typeof rawFailure.pageState === "object" ? rawFailure.pageState : undefined;
  const round = typeof body?.round === "number" && Number.isFinite(body.round) ? Math.max(0, Math.min(1, Math.round(body.round))) : 0;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const controller = registerRun(runId);
  const onRequestAbort = () => controller.abort();
  request.signal.addEventListener("abort", onRequestAbort, { once: true });
  try {
    const suggestion = await suggestRecoveryActions({
      flow,
      failedStepIndex,
      failureDetail,
      failureCode,
      pageState: pageStateRaw,
      html: candidate.html,
      ownerId,
      ip,
      runId,
      signal: controller.signal,
      round,
    });
    if (controller.signal.aborted) return Response.json({ error: "已停止生成" }, { status: 409 });
    return Response.json({ actions: suggestion.actions, ...(suggestion.reason ? { reason: suggestion.reason } : {}) });
  } catch (error) {
    if (controller.signal.aborted) return Response.json({ error: "已停止生成" }, { status: 409 });
    console.warn("recovery suggestion failed", runId, error instanceof Error ? error.message : error);
    return Response.json({ actions: [], reason: "恢复建议暂不可用，继续按普通验收结果展示" });
  } finally {
    request.signal.removeEventListener("abort", onRequestAbort);
    unregisterRun(runId);
  }
}
