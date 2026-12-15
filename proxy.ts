import { NextRequest, NextResponse } from "next/server";
import { testHost } from "./app/account/site";
import { ticketValid } from "./app/account/server";

// Do not pass any browser cookies on to model providers or external rewrites.
export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/api/account") return NextResponse.next();
  if (
    path.startsWith("/api/") &&
    !ticketValid(request.cookies.get("nc-api")?.value ?? "")
  ) {
    return NextResponse.json(
      { error: "Sign in required" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  // No external model, sharing or sync gateways during the private auth trial.
  if (
    request.headers.get("host") === testHost &&
    ((path.startsWith("/api/") && path !== "/api/config") ||
      path === "/sharegpt")
  ) {
    return NextResponse.json(
      { error: "Disabled during acceptance" },
      { status: 403 },
    );
  }
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  return NextResponse.next({ request: { headers } });
}
export const config = {
  matcher: ["/api/:path*", "/sharegpt", "/google-fonts/:path*"],
};
