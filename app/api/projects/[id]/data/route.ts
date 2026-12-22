import { getOwnerId } from "@/lib/auth";
import { getAppData, putAppData } from "@/lib/bridge";

const ERRORS = {
  not_found: [404, "项目不存在"],
  bad_key: [400, "无效的数据键"],
  bad_value: [400, "数据无法保存"],
  too_large: [400, "单条数据过大"],
  too_many: [400, "保存的数据项过多"],
} as const;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const data = getAppData(ownerId, (await params).id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  return Response.json({ data });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const body = await request.json().catch(() => null);
  const key = typeof body?.key === "string" ? body.key : "";
  const result = putAppData(ownerId, (await params).id, key, body?.value);
  if (!result.ok) {
    const [status, error] = ERRORS[result.error];
    return Response.json({ error }, { status });
  }
  return Response.json({ ok: true });
}
