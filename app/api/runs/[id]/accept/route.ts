import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import {
  failRun,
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
  hasNewBreakage,
  hasRegressionFailure,
  markHistoricalFailures,
  sanitizeVerificationReport,
} from "@/lib/verify/spec";

// 候选验收通过（或用户手动关闭了误报项）后保存为不可变版本。
// 修改类候选有反馈条件时：目标条件可量化改善且没有新破坏才保存；历史遗留失败不阻塞并标记出来。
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
  if (base.incomplete) {
    return Response.json({ error: "自动验收尚未完成全部流程，不能保存版本或人工关闭" }, { status: 422 });
  }
  const report = applyWaivers(base, waiveIds);

  const condition = candidate.condition_id ? (getFeedbackCondition(candidate.condition_id) ?? null) : null;
  const baseReport = candidate.base_version_id ? (getVersionChecks(candidate.base_version_id).report ?? null) : null;

  // 直接修改模式（视觉/样式等无法自动核对条件）：只要没有引入新的破坏就保存，
  // 目标效果交给用户预览/人工验证确认；基础版本已有的失败仍作为历史遗留不阻塞。
  if (candidate.kind === "modify" && condition?.mode === "direct") {
    const newBreakage = hasNewBreakage(report, candidate.flows, baseReport);
    if (newBreakage) {
      markCandidate(candidate.id, "failed", report);
      setCandidateOutcome(candidate.id, "未保存");
      const baseFailed = new Set((baseReport?.checks ?? []).filter((c) => c.status === "failed").map((c) => c.id));
      const baseFlows = new Set((baseReport?.checks ?? []).filter((c) => c.status === "failed" && c.flowId).map((c) => c.flowId));
      const broken = report.checks.filter((c) => c.status === "failed" && !c.waived && (
        c.kind === "generic" || c.kind === "infra"
          ? !baseFailed.has(c.id)
          : !(c.flowId && baseFlows.has(c.flowId)) && !baseFailed.has(c.id)
      ));
      const message = `修改引入了原有功能的新破坏，当前版本保持不变：${broken.map((c) => c.title).join("、") || "新增回归检查未通过"}`;
      failRun(runId, message);
      return Response.json({ error: message, final: true, report }, { status: 422 });
    }
    const finalReport = markHistoricalFailures({
      ...report,
      note: report.note ?? "样式/视觉类修改，已按描述完成；目标效果请人工预览确认",
    }, baseReport);
    const version = saveVersion(run.project_id, runId, candidate.html, {
      kind: candidate.kind,
      instruction: candidate.instruction,
      checks: { flows: candidate.flows, report: finalReport },
    });
    markCandidate(candidate.id, "passed", finalReport);
    setCandidateOutcome(candidate.id, "已保存（直接修改）");
    return Response.json({
      saved: true, version, checks: finalReport.checks.length,
      verdict: finalReport.verdict, report: finalReport, direct: true,
    });
  }

  // 新的反馈条件模式：目标有可量化改善 + 无新破坏才保存；旧历史失败只标记不阻塞
  if (candidate.kind === "modify" && condition && condition.flows.length) {
    const progress = conditionProgress(condition.flows, report);
    const improved = progress.passed > condition.baseline_passed;
    const complete = progress.total > 0 && progress.passed >= progress.total;
    const newBreakage = hasNewBreakage(report, candidate.flows, baseReport);
    if (newBreakage) {
      markCandidate(candidate.id, "failed", report);
      setCandidateOutcome(candidate.id, "未保存");
      const baseFailed = new Set((baseReport?.checks ?? []).filter((c) => c.status === "failed").map((c) => c.id));
      const baseFlows = new Set((baseReport?.checks ?? []).filter((c) => c.status === "failed" && c.flowId).map((c) => c.flowId));
      const broken = report.checks.filter((c) => c.status === "failed" && !c.waived && (
        c.kind === "generic" || c.kind === "infra"
          ? !baseFailed.has(c.id)
          : !(c.flowId && baseFlows.has(c.flowId)) && !baseFailed.has(c.id)
      ));
      const message = `修改引入了原有功能的新破坏，当前版本保持不变：${broken.map((c) => c.title).join("、") || "新增回归检查未通过"}`;
      failRun(runId, message);
      return Response.json({ error: message, final: true, report }, { status: 422 });
    }
    if (!improved) {
      markCandidate(candidate.id, "failed", report);
      setCandidateOutcome(candidate.id, "未保存");
      const message = `目标反馈条件没有改善（修改前 ${condition.baseline_passed}/${condition.baseline_total}，当前 ${progress.passed}/${progress.total}），不保存本次候选。${report.note ?? ""}`.slice(0, 600);
      failRun(runId, message);
      return Response.json({ error: message, report, progress }, { status: 422 });
    }
    const improvedPartial = !complete;
    const finalReport = markHistoricalFailures({
      ...report,
      ...(improvedPartial ? { note: "目标问题有改善，但仍有未完成项" } : report.note ? { note: report.note } : {}),
    }, baseReport);
    const version = saveVersion(run.project_id, runId, candidate.html, {
      kind: candidate.kind,
      instruction: candidate.instruction,
      improvedPartial,
      checks: { flows: candidate.flows, report: finalReport },
    });
    markCandidate(candidate.id, "passed", finalReport);
    setCandidateOutcome(candidate.id, improvedPartial ? "已保存（部分改善）" : "已保存");
    return Response.json({
      saved: true, version, checks: finalReport.checks.length, verdict: finalReport.verdict,
      report: finalReport, improvedPartial, progress,
    });
  }

  // 兼容旧流程/非条件候选：保持原有回归门禁
  const regression = (candidate.kind === "modify" || candidate.kind === "fix") && hasRegressionFailure(report, candidate.flows);
  const blocked = report.verdict === "blocked";

  if (blocked || regression) {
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
  setCandidateOutcome(candidate.id, "已保存");
  return Response.json({ saved: true, version, checks: report.checks.length, verdict: report.verdict, report });
}
