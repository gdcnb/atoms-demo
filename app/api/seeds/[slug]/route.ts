import { getOwnerId } from "@/lib/auth";
import { copySeed } from "@/lib/seeds";

export async function POST(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const ownerId = await getOwnerId();
  const id = copySeed(ownerId, (await params).slug);
  if (!id) return Response.json({ error: "预置项目不存在" }, { status: 404 });
  return Response.json({ id }, { status: 201 });
}
