import { getOwnerId } from "@/lib/auth";
import { getCandidate, getOwnedRun, setCandidateReport } from "@/lib/runs";
import { sanitizeVerificationReport } from "@/lib/verify/spec";

// 定向验证的修复链结束后，客户端补跑完整验收并把完整报告写回失败候选，
// 保证人工复核/人工关闭看到的是全部流程结果；不改变候选/任务状态。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.kind === "plan") return Response.json({ error: "规划任务没有验收报告" }, { status: 409 });

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  if (candidate.status !== "failed") return Response.json({ error: "候选版本状态已变化，请刷新" }, { status: 409 });

  const report = sanitizeVerificationReport(body?.report);
  if (!report) return Response.json({ error: "验收结果格式不正确" }, { status: 400 });
  if (report.incomplete) return Response.json({ error: "只能是完整验收报告" }, { status: 400 });
  setCandidateReport(candidate.id, report);
  return Response.json({ report });
}
