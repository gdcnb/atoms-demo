import { getOwnerId } from "@/lib/auth";
import { rollbackVersion } from "@/lib/runs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const versionId = typeof body?.versionId === "string" ? body.versionId : "";
  if (!versionId) return Response.json({ error: "缺少版本 ID" }, { status: 400 });

  const result = rollbackVersion(ownerId, id, versionId);
  if ("error" in result) {
    const error = result.error === "busy" ? "有任务正在进行，请稍后再回滚" : "项目或版本不存在";
    return Response.json({ error }, { status: result.error === "busy" ? 409 : 404 });
  }
  return Response.json(result.version, { status: 201 });
}
