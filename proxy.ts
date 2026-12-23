import { NextResponse, type NextRequest } from "next/server";

const UUID = /^[0-9a-f-]{36}$/;

// 首次访问时在页面请求上就签发 owner_id，避免页面并发发起的多个首个 API 请求
// 各自签发不同 Cookie 互相覆盖，导致刚创建的项目和当前身份对不上
export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  const existing = request.cookies.get("owner_id")?.value;
  if (!existing || !UUID.test(existing)) {
    const secure = request.headers.get("x-forwarded-proto") === "https";
    response.cookies.set("owner_id", crypto.randomUUID(), {
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      maxAge: 60 * 60 * 24 * 90,
    });
  }
  return response;
}

export const config = {
  // 只在工作台和它自己的接口上签发身份；公开应用页/公开接口不能带 owner_id
  matcher: ["/", "/api/projects", "/api/projects/:path*", "/api/runs/:path*", "/api/seeds", "/api/seeds/:path*"],
};
