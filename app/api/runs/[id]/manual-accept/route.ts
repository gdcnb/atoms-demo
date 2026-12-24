import { getOwnerId } from "@/lib/auth";
import { getCandidate, getOwnedRun, getVersionChecks, markCandidate, saveVersion, setCandidateOutcome } from "@/lib/runs";
import {
  buildManualPendingReport,
  manualVerifyBlockReason,
  sanitizeVerificationReport,
} from "@/lib/verify/spec";

// 自动验收异常时由用户切换“人工验证”：停止自动验收，把当前候选保存为“人工验证中”版本，
// 由用户手动走查；不可用场景（硬检查失败/新增破坏/页面打不开）服务端同样拒绝保存。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.kind === "plan") return Response.json({ error: "规划任务不能保存版本" }, { status: 409 });
  if (run.status !== "running") return Response.json({ error: "任务已结束，不能再人工验证保存" }, { status: 409 });

  const body = await request.json().catch(() => null);
  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : "";
  const candidate = getCandidate(runId, candidateId);
  if (!candidate) return Response.json({ error: "候选版本不存在" }, { status: 404 });
  if (candidate.status !== "pending") return Response.json({ error: "候选版本已处理，请刷新" }, { status: 409 });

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
  if (!rawChecks.length) return Response.json({ error: "缺少自动验收进度，不能切换人工验证" }, { status: 400 });
  const draft = sanitizeVerificationReport({
    ok: false,
    verdict: "blocked",
    durationMs: 0,
    flowsCount: candidate.flows.length,
    checks: rawChecks,
  });
  if (!draft) return Response.json({ error: "自动验收进度格式不正确" }, { status: 400 });

  const baseReport = candidate.base_version_id ? (getVersionChecks(candidate.base_version_id).report ?? null) : null;
  const blocked = manualVerifyBlockReason({
    kind: candidate.kind,
    flows: candidate.flows,
    checks: draft.checks,
    baseReport,
  });
  if (blocked) {
    return Response.json({ error: `当前候选不可用，不能人工验证保存：${blocked}`, blocked: true }, { status: 422 });
  }

  const report = buildManualPendingReport(draft.checks, candidate.flows, Date.now());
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
