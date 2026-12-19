import { NextRequest, NextResponse } from "next/server";
import { phoneOnly, syncEnabled } from "./app/account/site";
import { ticketValid } from "./app/account/server";
import { unavailable } from "./app/account/gateways";

export function proxy(request: NextRequest) {
  if (phoneOnly()) return unavailable();
  const path = request.nextUrl.pathname;
  if (
    path === "/api/account/sync" &&
    request.method === "POST" &&
    syncEnabled()
  )
    return NextResponse.next();
  if (path === "/api/account") return NextResponse.next();
  if (path !== "/api/config") return unavailable();
  // This short-lived ticket is only for non-private UI settings. Never use
  // it as authorization to access user data or to invoke a paid service.
  if (!ticketValid(request.cookies.get("nc-api")?.value ?? "")) {
    return NextResponse.json(
      { error: "Sign in required" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*", "/sharegpt/:path*", "/google-fonts/:path*"],
};
