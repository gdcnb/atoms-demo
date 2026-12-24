import { headers } from "next/headers";
import { compileFeedbackCondition } from "@/lib/agent/acceptance";
import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import {
  failRun,
  getCurrentVersion,
  getFeedbackCondition,
  getOwnedRun,
  registerRun,
  setFeedbackConditionBaseline,
  setFeedbackConditionDirect,
  unregisterRun,
  updateFeedbackConditionFlows,
} from "@/lib/runs";
import { conditionProgress, flowSignature, sanitizeVerificationReport } from "@/lib/verify/spec";

// 接收客户端在当前版本上跑出的反馈条件基线结果：
// - 当前版本确实不满足条件：记录基线并进入修改；
// - 条件已满足：做一次“辨别力重试”让编译器写出能区分当前/修复后的条件，仍无法区分就降级为直接修改；
// - 基线核对跑不出结果：同样降级直接修改，不能把用户卡死在修改之前。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.status !== "running" || run.kind !== "modify") {
    return Response.json({ error: "任务已结束，不能再确认条件" }, { status: 409 });
  }
  const body = await request.json().catch(() => null);
  const conditionId = typeof body?.conditionId === "string" ? body.conditionId : "";
  const condition = getFeedbackCondition(conditionId);
  if (!condition || condition.run_id !== runId || condition.project_id !== run.project_id) {
    return Response.json({ error: "反馈条件不存在或不属于本次任务" }, { status: 404 });
  }
  if (condition.mode === "direct") {
    return Response.json({ proceed: true, direct: true, conditionId: condition.id });
  }
  if (body?.fallbackDirect === true) {
    const summary = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim() : condition.instruction;
    setFeedbackConditionDirect(condition.id, summary);
    return Response.json({
      proceed: false,
      direct: true,
      conditionId: condition.id,
      message: "自动核对无法完成，已改为直接按你的描述修改，请在预览中确认效果",
    });
  }
  const report = sanitizeVerificationReport(body?.report);
  if (!report) return Response.json({ error: "反馈条件基线结果格式不正确" }, { status: 400 });
  const retried = body?.retried === true;
  const progress = conditionProgress(condition.flows, report);
  const flowIds = new Set(condition.flows.map((flow) => flow.id));
  const checks = report.checks.filter((check) => (check.flowId && flowIds.has(check.flowId)) || flowIds.has(check.id.replace(/^flow-/, "")));
  const failed = checks.filter((check) => check.status === "failed" && !check.waived);
  const switchDirect = (message: string, summary: string = condition.instruction) => {
    setFeedbackConditionDirect(condition.id, summary.slice(0, 300));
    return Response.json({ proceed: false, direct: true, conditionId: condition.id, message, progress, report });
  };

  if (!checks.length) {
    const detail = report.checks.find((check) => check.status === "failed")?.detail;
    return switchDirect(`当前版本无法完成这项自动核对${detail ? `（${detail.slice(0, 120)}）` : ""}，已改为直接按你的描述修改，请在预览中确认效果`);
  }
  if (!failed.length) {
    if (retried) {
      return switchDirect(`当前版本已满足自动核对条件（${progress.passed}/${progress.total}），已改为直接按你的描述修改`);
    }
    const controller = registerRun(runId);
    try {
      const project = getProject(ownerId, run.project_id);
      const requirement = String(project?.messages.find((m) => m.role === "user")?.content ?? "");
      const current = getCurrentVersion(run.project_id);
      const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
      const refined = await compileFeedbackCondition({
        mode: "modify",
        requirement,
        instruction: condition.instruction,
        html: current?.html ?? "",
        ownerId,
        ip,
        runId,
        signal: controller.signal,
        allowClarify: false,
        refine: { flows: condition.flows, baselineSatisfied: true },
      });
      if (controller.signal.aborted) {
        failRun(runId, "已停止生成");
        return Response.json({ error: "已停止生成" }, { status: 409 });
      }
      if (refined.ok && refined.mode === "condition") {
        const same = refined.flows.length === condition.flows.length
          && refined.flows.every((flow, index) => flowSignature(flow) === flowSignature(condition.flows[index]));
        if (!same) {
          updateFeedbackConditionFlows(condition.id, refined.flows);
          return Response.json({
            proceed: false,
            retryBaseline: true,
            conditionId: condition.id,
            flows: refined.flows,
            message: "已调整自动核对条件，正在重新确认当前版本",
          });
        }
        return switchDirect("当前版本已满足自动核对条件，且无法生成更有区分度的条件，已改为直接按你的描述修改");
      }
      if (refined.ok && refined.mode === "direct") {
        return switchDirect("当前版本已满足上一版自动核对条件，已改为直接按你的描述修改", refined.summary);
      }
      return switchDirect("当前版本已满足上一版自动核对条件，已改为直接按你的描述修改");
    } catch (error) {
      if (controller.signal.aborted) {
        failRun(runId, "已停止生成");
        return Response.json({ error: "已停止生成" }, { status: 409 });
      }
      console.warn("condition refine failed", runId, error instanceof Error ? error.message : error);
      return switchDirect("当前版本已满足上一版自动核对条件，已改为直接按你的描述修改");
    } finally {
      unregisterRun(runId);
    }
  }
  setFeedbackConditionBaseline(condition.id, report, progress.passed, progress.total);
  return Response.json({ proceed: true, progress, report });
}
