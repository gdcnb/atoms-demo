import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import {
  getCandidate,
  getFeedbackCondition,
  getOwnedRun,
  getVersionChecks,
  markCandidate,
  saveVersion,
  setCandidateOutcome,
  setCandidateReport,
} from "@/lib/runs";
import {
  applyWaivers,
  conditionProgress,
  isPendingCheck,
  markHistoricalFailures,
  sanitizeVerificationReport,
  usabilityFailure,
} from "@/lib/verify/spec";

// 自动验证只作为人工回归的辅助：
// - 只有确认页面不可用（open / existing-data 失败）才禁止保存新版本；
// - 其余流程失败、回归失败、目标条件未通过、自动验证未完成都允许保存，
//   问题保留在版本报告里，由用户在预览中人工走查确认。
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

  // 本次刚跑完的验收结果以请求里的为准；客户端报告里的 waived 一律剥掉，人工关闭只能由服务端写入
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
  const report = applyWaivers(base, waiveIds);

  const condition = candidate.condition_id ? (getFeedbackCondition(candidate.condition_id) ?? null) : null;
  const baseReport = candidate.base_version_id ? (getVersionChecks(candidate.base_version_id).report ?? null) : null;
  const annotated = candidate.kind === "generate" ? report : markHistoricalFailures(report, baseReport);

  // 唯一硬阻断：确认页面本身不可用。允许人工确认关闭可用性项后保存（兜底 override）。
  const unusable = usabilityFailure(annotated.checks);
  if (unusable) {
    if (waiveIds.length) {
      setCandidateReport(candidate.id, annotated);
      return Response.json({
        saved: false,
        unusable: true,
        report: annotated,
        remaining: annotated.checks.filter((c) => c.status === "failed" && !c.waived).map((c) => c.id),
      });
    }
    const message = `页面当前不可用，未保存新版本：${unusable.title}${unusable.detail ? `（${unusable.detail.slice(0, 240)}）` : ""}`;
    return Response.json({ error: message, unusable: true, report: annotated }, { status: 422 });
  }

  const pending = annotated.checks.filter(isPendingCheck);
  const newPending = pending.filter((c) => !c.historical);
  const progress = condition?.mode === "condition" && condition.flows.length
    ? conditionProgress(condition.flows, annotated)
    : null;
  const note = annotated.incomplete
    ? "自动验证未完成，已保存新版本，请人工走查确认"
    : newPending.length
      ? `已保存新版本；自动验证发现 ${newPending.length} 项待人工回归确认`
      : pending.length
        ? `已保存新版本；保留了 ${pending.length} 项历史遗留项，请人工确认`
        : annotated.note;
  const finalReport = { ...annotated, ...(note ? { note } : {}) };

  const version = saveVersion(run.project_id, runId, candidate.html, {
    kind: candidate.kind,
    instruction: candidate.instruction,
    checks: { flows: candidate.flows, report: finalReport },
  });
  markCandidate(candidate.id, "passed", finalReport);
  setCandidateOutcome(candidate.id, pending.length ? `已保存（${pending.length} 项待人工确认）` : "已保存");
  return Response.json({
    saved: true,
    version,
    checks: finalReport.checks.length,
    verdict: finalReport.verdict,
    report: finalReport,
    pendingCount: pending.length,
    ...(progress ? { progress } : {}),
  });
}
