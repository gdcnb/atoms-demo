import { cookies, headers } from "next/headers";

const COOKIE = "owner_id";
const VISITOR_COOKIE = "app_visitor_id";
const UUID = /^[0-9a-f-]{36}$/;

async function issueAnonymousId(name: string) {
  const jar = await cookies();
  const existing = jar.get(name)?.value;
  if (existing && UUID.test(existing)) return existing;

  const id = crypto.randomUUID();
  const secure = (await headers()).get("x-forwarded-proto") === "https";
  jar.set(name, id, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 60 * 60 * 24 * 90 });
  return id;
}

// 匿名身份：服务端签发的 httpOnly Cookie，无需注册。只能在 Route Handler 中调用
export async function getOwnerId() {
  return issueAnonymousId(COOKIE);
}

// 只读已有 owner_id，不签发新 Cookie（公开应用判断访问者是否为所有者时用）
export async function readOwnerId() {
  const existing = (await cookies()).get(COOKIE)?.value;
  return existing && UUID.test(existing) ? existing : null;
}

// 公开应用的匿名访客身份，与 owner_id 隔离
export async function getVisitorId() {
  return issueAnonymousId(VISITOR_COOKIE);
}
