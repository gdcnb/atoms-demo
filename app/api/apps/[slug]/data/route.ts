import { getVisitorId, readOwnerId } from "@/lib/auth";
import { getAppData, getVisitorAppData, putAppData, putVisitorAppData } from "@/lib/bridge";
import { getPublicationTarget } from "@/lib/publications";

const ERRORS = {
  not_found: [404, "应用不存在或已取消发布"],
  bad_key: [400, "无效的数据键"],
  bad_value: [400, "数据无法保存"],
  too_large: [400, "单条数据过大"],
  too_many: [400, "保存的数据项过多"],
} as const;

type Principal =
  | { target: { project_id: string; owner_id: string; slug: string }; scope: "owner"; ownerId: string }
  | { target: { project_id: string; owner_id: string; slug: string }; scope: "visitor"; visitorId: string };

async function resolvePrincipal(slug: string): Promise<Principal | { error: "not_found" }> {
  const target = getPublicationTarget(slug);
  if (!target) return { error: "not_found" };
  const ownerId = await readOwnerId();
  if (ownerId && ownerId === target.owner_id) {
    return { target, scope: "owner", ownerId };
  }
  const visitorId = await getVisitorId();
  return { target, scope: "visitor", visitorId };
}

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const principal = await resolvePrincipal((await params).slug);
  if ("error" in principal) return Response.json({ error: "应用不存在或已取消发布" }, { status: 404 });
  const data = principal.scope === "owner"
    ? getAppData(principal.ownerId, principal.target.project_id)
    : getVisitorAppData(principal.target.project_id, principal.visitorId);
  return Response.json({ data: data ?? {} });
}

export async function PUT(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const principal = await resolvePrincipal((await params).slug);
  if ("error" in principal) return Response.json({ error: "应用不存在或已取消发布" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const key = typeof body?.key === "string" ? body.key : "";
  const result = principal.scope === "owner"
    ? putAppData(principal.ownerId, principal.target.project_id, key, body?.value)
    : putVisitorAppData(principal.target.project_id, principal.visitorId, key, body?.value);
  if (!result.ok) {
    const [status, error] = ERRORS[result.error];
    return Response.json({ error }, { status });
  }
  return Response.json({ ok: true });
}
