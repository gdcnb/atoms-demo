import { getOwnerId } from "@/lib/auth";
import { publishProject, unpublishProject } from "@/lib/publications";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const versionId = typeof body?.versionId === "string" && body.versionId ? body.versionId : undefined;
  const result = publishProject(ownerId, id, versionId);
  if ("error" in result) {
    if (result.error === "no_version") return Response.json({ error: "还没有可发布的版本" }, { status: 400 });
    if (result.error === "conflict") return Response.json({ error: "发布失败，请重试" }, { status: 500 });
    return Response.json({ error: "项目或版本不存在" }, { status: 404 });
  }
  return Response.json(
    { slug: result.publication.slug, version_seq: result.publication.version_seq, url: `/a/${result.publication.slug}` },
    { status: result.created ? 201 : 200 },
  );
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const result = unpublishProject(ownerId, (await params).id);
  if ("error" in result) return Response.json({ error: "项目不存在" }, { status: 404 });
  return Response.json({ ok: true });
}
