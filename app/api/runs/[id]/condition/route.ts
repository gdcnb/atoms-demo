import { getOwnerId } from "@/lib/auth";
import { failRun, getFeedbackCondition, getOwnedRun, setFeedbackConditionBaseline } from "@/lib/runs";
import { conditionProgress, sanitizeVerificationReport } from "@/lib/verify/spec";

// 接收客户端在当前版本上跑出的反馈条件基线结果：当前版本确实不满足时才允许进入修改。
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
  const report = sanitizeVerificationReport(body?.report);
  if (!report) return Response.json({ error: "反馈条件基线结果格式不正确" }, { status: 400 });
  const progress = conditionProgress(condition.flows, report);
  const flowIds = new Set(condition.flows.map((flow) => flow.id));
  const checks = report.checks.filter((check) => (check.flowId && flowIds.has(check.flowId)) || flowIds.has(check.id.replace(/^flow-/, "")));
  const failed = checks.filter((check) => check.status === "failed" && !check.waived);
  if (!checks.length) {
    const detail = report.checks.find((check) => check.status === "failed")?.detail;
    const message = `当前版本无法完成这项核对${detail ? `（${detail.slice(0, 160)}）` : ""}，请手动确认问题现象或补充更具体的信息；本次没有修改代码。`;
    failRun(runId, message);
    return Response.json({ proceed: false, error: message, message, progress, report }, { status: 422 });
  }
  if (!failed.length) {
    const message = `当前版本已经满足你描述的条件（${progress.passed}/${progress.total} 项），无法自动确认还需要改什么；请补充具体现象、位置或期望，或人工确认。本次没有修改代码。`;
    failRun(runId, message);
    return Response.json({ proceed: false, error: message, message, progress, report }, { status: 422 });
  }
  setFeedbackConditionBaseline(condition.id, report, progress.passed, progress.total);
  return Response.json({ proceed: true, progress, report });
}
