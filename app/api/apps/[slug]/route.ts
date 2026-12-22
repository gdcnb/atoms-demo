import { getPublishedApp } from "@/lib/publications";

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const app = getPublishedApp((await params).slug);
  if (!app) return Response.json({ error: "应用不存在或已取消发布" }, { status: 404 });
  return Response.json(
    {
      slug: app.slug,
      title: app.title,
      html: app.html,
      versionSeq: app.version_seq,
      publishedAt: app.updated_at,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
