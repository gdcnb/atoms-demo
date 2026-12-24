import { getOwnerId } from "@/lib/auth";
import { getCandidate, getOwnedRun } from "@/lib/runs";

// 尚未保存为版本的候选 HTML，用于“手动验证”时在沙箱预览里实际操作
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id: runId } = await params;
  const run = getOwnedRun(ownerId, runId);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  const candidate = getCandidate(runId);
  if (!candidate) return Response.json({ error: "没有候选版本" }, { status: 404 });
  return Response.json({
    id: candidate.id,
    html: candidate.html,
    kind: candidate.kind,
    title: "",
    flows: candidate.flows,
    attempt: candidate.attempt,
    status: candidate.status,
    baseVersionId: candidate.base_version_id ?? null,
  });
}
