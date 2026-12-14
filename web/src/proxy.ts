import { NextResponse, type NextRequest } from "next/server";
import {
  resolveSessionSecret,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "./lib/session-token";

const PUBLIC_EXACT_PATHS = new Set<string>([
  "/login",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/session",
]);

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  if (pathname.startsWith("/api/v1/")) return true;
  if (pathname.startsWith("/api/ingest/")) return true;
  if (
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/images/") ||
    pathname === "/favicon.ico"
  ) {
    return true;
  }
  return false;
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySessionToken(token, resolveSessionSecret());
  if (session) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { ok: false, error: "未登录或会话已失效，请重新登录内网管理后台" },
      { status: 401 },
    );
  }

  const loginUrl = new URL("/login", request.url);
  if (pathname !== "/") {
    loginUrl.searchParams.set("next", `${pathname}${search}`);
  }
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Exclude static assets and large streaming upload routes (each upload route enforces
  // requireAdminApiSession/getCurrentAdminSession internally) so Next.js 16 proxy never
  // buffers or truncates multi-hundred-MB uploads at proxyClientMaxBodySize.
  matcher: [
    "/((?!_next/static|_next/image|images/|favicon.ico|api/admin/db-ops/uploads|api/admin/migrations/upload|api/admin/media/upload).*)",
  ],
};
