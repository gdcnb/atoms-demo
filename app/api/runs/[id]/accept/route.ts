import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import {
  failRun,
  getCandidate,
  getOwnedRun,
  markCandidate,
  saveVersion,
  setCandidateReport,
} from "@/lib/runs";
import { applyWaivers, hasRegressionFailure, sanitizeVerificationReport } from "@/lib/verify/spec";

// 候选验收通过（或用户手动关闭了误报项）后保存为不可变版本。
// 人工关闭场景允许从未通过的失败任务/候选提交，服务端重新计算结论，仍有阻断项则只记录暂不保存。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.kind === "plan") return Response.json({ error: "规划任务不能保存版本" }, { status: 409 });

  if (run.status === "succeeded") {
    const existing = getDb().prepare("SELECT id, seq FROM versions WHERE run_id = ?").get(runId) as { id: string; seq: number } | undefined;
    if (existing) return Response.json({ saved: true, version: existing });
    return Response.json({ error: "任务已结束但找不到版本" }, { status: 409 });
  }

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  if (candidate.status === "passed") return Response.json({ error: "候选版本已处理，请刷新" }, { status: 409 });

  const waiveIds: string[] = Array.isArray(body?.waiveCheckIds)
    ? body.waiveCheckIds.filter((id: unknown): id is string => typeof id === "string").slice(0, 60)
    : [];

  // 本次刚跑完的验收结果以请求里的为准（流程重绑后可能已有新的结果）；
  // 人工关闭尚未保存的失败候选时没有新报告，沿用候选上保存的失败报告。
  // 客户端报告里的 waived 一律剥掉：人工关闭只能由服务端按 waiveCheckIds 写入时间
  const rawIncoming = sanitizeVerificationReport(body?.report);
  const incoming = rawIncoming
    ? sanitizeVerificationReport({
      ...rawIncoming,
      checks: rawIncoming.checks.map((check) => {
        const clean = { ...check };
        delete clean.waived;
        return clean;
      }),
    })
    : null;
  const base = incoming || (candidate.report && sanitizeVerificationReport(candidate.report));
  if (!base) return Response.json({ error: "验收结果格式不正确" }, { status: 400 });
  if (base.incomplete) {
    return Response.json({ error: "自动验收尚未完成全部流程，不能保存版本或人工关闭" }, { status: 422 });
  }
  const report = applyWaivers(base, waiveIds);

  const regression = (candidate.kind === "modify" || candidate.kind === "fix") && hasRegressionFailure(report, candidate.flows);
  const blocked = report.verdict === "blocked";

  if (blocked || regression) {
    // 人工关闭了部分项但还没解除全部阻断：把进度记在候选上，界面继续列出剩余项
    if (waiveIds.length) {
      setCandidateReport(candidate.id, report);
      return Response.json({
        saved: false,
        report,
        remaining: report.checks.filter((c) => c.status === "failed" && !c.waived).map((c) => c.id),
      });
    }
    if (regression) {
      const existing = new Set(candidate.flows.filter((f) => f.source === "existing").map((f) => f.id));
      const failed = report.checks.filter((c) => c.kind === "flow" && c.status === "failed" && !c.waived && c.flowId && existing.has(c.flowId));
      const message = `修改破坏了已有功能，当前版本保持不变：${failed.map((c) => c.title).join("、") || "回归检查未通过"}`;
      markCandidate(candidate.id, "failed", report);
      failRun(runId, message);
      return Response.json({ error: message, final: true }, { status: 422 });
    }
    return Response.json({ error: "自动验收不可用，暂不保存版本", report }, { status: 422 });
  }

  const version = saveVersion(run.project_id, runId, candidate.html, {
    kind: candidate.kind,
    instruction: candidate.instruction,
    checks: { flows: candidate.flows, report },
  });
  markCandidate(candidate.id, "passed", report);
  return Response.json({ saved: true, version, checks: report.checks.length, verdict: report.verdict, report });
}
