import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getProject } from "@/lib/projects";
import { getVersionChecks, updateVersionReport } from "@/lib/runs";
import { applyWaivers, sanitizeVerificationReport } from "@/lib/verify/spec";

// 已保存版本的人工复核：只更新 version_checks.report 里的 waived 标记和结论，
// 不改版本 HTML（版本内容仍不可变）
export async function POST(request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  const ownerId = await getOwnerId();
  const { id: projectId, versionId } = await params;
  const project = getProject(ownerId, projectId);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });
  const version = getDb().prepare("SELECT id FROM versions WHERE id = ? AND project_id = ?").get(versionId, projectId);
  if (!version) return Response.json({ error: "版本不存在" }, { status: 404 });

  const body = await request.json().catch(() => null);
  const ids = Array.isArray(body?.checkIds)
    ? body.checkIds.filter((id: unknown): id is string => typeof id === "string").slice(0, 60)
    : [];
  if (!ids.length) return Response.json({ error: "缺少要关闭的检查项" }, { status: 400 });

  const { report } = getVersionChecks(versionId);
  const clean = report ? sanitizeVerificationReport(report) : null;
  if (!clean) return Response.json({ error: "这个版本没有可复核的验收记录" }, { status: 400 });
  const next = applyWaivers(clean, ids);
  updateVersionReport(versionId, next);
  return Response.json({ report: next });
}
