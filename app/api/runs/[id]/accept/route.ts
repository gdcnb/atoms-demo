import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getCandidate, getOwnedRun, markCandidate, saveVersion } from "@/lib/runs";
import { sanitizeVerificationReport } from "@/lib/verify/spec";

// 候选在客户端浏览器里验收通过后，才在这里晋升为不可变版本
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });

  if (run.status === "succeeded") {
    const existing = getDb().prepare("SELECT id, seq FROM versions WHERE run_id = ?").get(runId) as { id: string; seq: number } | undefined;
    if (existing) return Response.json({ version: existing });
    return Response.json({ error: "任务已结束但找不到版本" }, { status: 409 });
  }
  if (run.status !== "running" || run.kind === "plan") {
    return Response.json({ error: "任务已结束，不能再保存版本" }, { status: 409 });
  }

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  if (candidate.status !== "pending") return Response.json({ error: "候选版本已处理，请刷新" }, { status: 409 });

  const report = sanitizeVerificationReport(body?.report);
  if (!report) return Response.json({ error: "验收结果格式不正确" }, { status: 400 });
  if (!report.ok) return Response.json({ error: "自动验收未通过，不能保存为版本" }, { status: 422 });

  const version = saveVersion(run.project_id, runId, candidate.html, {
    kind: candidate.kind,
    instruction: candidate.instruction,
    checks: { flows: candidate.flows, report },
  });
  markCandidate(candidate.id, "passed", report);
  return Response.json({ version, checks: report.checks.length });
}
