import { getOwnerId } from "@/lib/auth";
import { failRun, getOwnedRun } from "@/lib/runs";

// 验收器自身无法完成任务（例如无法启动浏览器检查）时结束任务，不用模型去“修”应用
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const run = getOwnedRun(ownerId, id);
  if (!run) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (run.status !== "running") return Response.json({ error: "任务已结束" }, { status: 409 });
  const body = await request.json().catch(() => null);
  const raw = typeof body?.message === "string" ? body.message.trim() : "";
  failRun(id, (raw || "自动验收未能完成，请重试").slice(0, 600));
  return Response.json({ ok: true });
}
