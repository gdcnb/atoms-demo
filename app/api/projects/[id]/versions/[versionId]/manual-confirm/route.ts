import { getOwnerId } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getProject } from "@/lib/projects";
import { getVersionChecks, updateVersionReport } from "@/lib/runs";
import { applyManualConfirmation, sanitizeVerificationReport } from "@/lib/verify/spec";

// 人工走查确认正常：等价于把全部未通过/未执行项人工关闭；只更新验收记录，不改版本 HTML
export async function POST(_request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  const ownerId = await getOwnerId();
  const { id: projectId, versionId } = await params;
  const project = getProject(ownerId, projectId);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });
  const version = getDb().prepare("SELECT id FROM versions WHERE id = ? AND project_id = ?").get(versionId, projectId);
  if (!version) return Response.json({ error: "版本不存在" }, { status: 404 });

  const { report } = getVersionChecks(versionId);
  const clean = report ? sanitizeVerificationReport(report) : null;
  if (!clean?.manual) return Response.json({ error: "当前版本不是在人工验证中的版本" }, { status: 400 });
  if (clean.manual.state === "confirmed") return Response.json({ report: clean, already: true });
  const confirmed = applyManualConfirmation(clean);
  updateVersionReport(versionId, confirmed);
  return Response.json({ report: confirmed });
}
