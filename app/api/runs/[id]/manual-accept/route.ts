import { getOwnerId } from "@/lib/auth";
import {
  abortActiveRun,
  getCandidate,
  getOwnedRun,
  getVersionByRunId,
  markCandidate,
  saveVersion,
  setCandidateOutcome,
} from "@/lib/runs";
import {
  buildManualPendingReport,
  sanitizeVerificationReport,
  type VerificationCheck,
} from "@/lib/verify/spec";

// 人工验证兜底：只要该轮产生了未保存的最新候选，用户随时可以接管并保存为“人工验证中”版本。
// 自动验收结果只作为待人工确认的证据保留，不再是阻止保存的门禁。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.kind === "plan") return Response.json({ error: "规划任务不能保存版本" }, { status: 409 });

  const existing = run.status === "succeeded" ? getVersionByRunId(runId) : undefined;
  if (existing) {
    return Response.json({ saved: true, manual: true, version: existing, already: true });
  }
  if (run.status === "succeeded") {
    return Response.json({ error: "任务已结束但找不到版本" }, { status: 409 });
  }

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId || undefined);
  if (!candidate) return Response.json({ error: "没有可人工验证的候选版本" }, { status: 404 });
  const latest = getCandidate(runId);
  if (!latest || latest.id !== candidate.id) {
    return Response.json({ error: "已有更新的候选版本，请刷新后重试" }, { status: 409 });
  }
  if (candidate.status !== "pending" && candidate.status !== "failed") {
    return Response.json({ error: "候选版本已处理，请刷新" }, { status: 409 });
  }

  const rawChecks = Array.isArray(body?.checks)
    ? body.checks.slice(0, 60).map((raw: unknown) => {
      if (!raw || typeof raw !== "object") return raw;
      const check = raw as Record<string, unknown>;
      if (check.status !== "running") return check;
      return {
        ...check,
        status: "skipped",
        detail: typeof check.detail === "string" && check.detail.trim() ? check.detail : "人工验证：已停止自动验收",
      };
    })
    : [];
  let checks: VerificationCheck[] = [];
  if (rawChecks.length) {
    const draft = sanitizeVerificationReport({
      ok: false,
      verdict: "blocked",
      durationMs: 0,
      flowsCount: candidate.flows.length,
      checks: rawChecks,
    });
    if (!draft) return Response.json({ error: "自动验收进度格式不正确" }, { status: 400 });
    checks = draft.checks;
  } else if (candidate.report?.checks?.length) {
    const fallback = sanitizeVerificationReport(candidate.report);
    if (fallback) checks = fallback.checks;
  }

  // run 还在进行时（例如正在生成下一轮修复候选）先中止在途模型调用；
  // 之后的同步保存会先写入版本并把 run 置为 succeeded，迟到的 failRun 不会再覆盖。
  if (run.status === "running") abortActiveRun(runId);

  const report = buildManualPendingReport(checks, candidate.flows, Date.now());
  const version = saveVersion(run.project_id, runId, candidate.html, {
    kind: candidate.kind,
    instruction: candidate.instruction,
    checks: { flows: candidate.flows, report },
    manualPending: true,
  });
  markCandidate(candidate.id, "passed", report);
  setCandidateOutcome(candidate.id, "已保存（人工验证中）");
  return Response.json({ saved: true, manual: true, version, report });
}
