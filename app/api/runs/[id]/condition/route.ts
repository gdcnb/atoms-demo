import { getOwnerId } from "@/lib/auth";
import { getFeedbackCondition, getOwnedRun } from "@/lib/runs";

// 兼容旧接口：修改前的条件基线门禁已取消。
// 反馈条件仍会编译成修改后的辅助核对流程，但不再在此之前跑基线，也不以此阻止修改。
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
  return Response.json({
    proceed: true,
    conditionId: condition.id,
    direct: condition.mode === "direct",
    message: "自动核对仅作为修改后的辅助参考，已直接进入修改",
  });
}
