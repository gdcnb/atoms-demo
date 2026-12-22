import { getOwnerId } from "@/lib/auth";
import { cancelRun } from "@/lib/runs";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const result = cancelRun(ownerId, (await params).id);
  if (result === "not_found") return Response.json({ error: "任务不存在" }, { status: 404 });
  return Response.json({ ok: true, status: result });
}
