import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";

// 把预览里的运行报错写进服务器日志，便于排查
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const data = getProject(ownerId, id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const message = String(body?.message ?? "").replace(/\s+/g, " ").slice(0, 500);
  console.warn("app-error", id, `version=${data.project.current_version_id}`, message);
  return Response.json({ ok: true });
}
