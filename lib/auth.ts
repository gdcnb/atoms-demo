import { cookies, headers } from "next/headers";

const COOKIE = "owner_id";
const UUID = /^[0-9a-f-]{36}$/;

// 匿名身份：服务端签发的 httpOnly Cookie，无需注册。只能在 Route Handler 中调用
export async function getOwnerId() {
  const jar = await cookies();
  const existing = jar.get(COOKIE)?.value;
  if (existing && UUID.test(existing)) return existing;

  const id = crypto.randomUUID();
  const secure = (await headers()).get("x-forwarded-proto") === "https";
  jar.set(COOKIE, id, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 60 * 60 * 24 * 90 });
  return id;
}
