import { getOwnerId } from "@/lib/auth";
import { getProject } from "@/lib/projects";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const data = getProject(ownerId, (await params).id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  return Response.json(data);
}
