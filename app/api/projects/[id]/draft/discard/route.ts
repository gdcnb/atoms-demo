import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";
import { discardWorkingDraft } from "@/lib/runs";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  if (!getProject(ownerId, id)) return Response.json({ error: "项目不存在" }, { status: 404 });
  discardWorkingDraft(id);
  return Response.json({ ok: true });
}
