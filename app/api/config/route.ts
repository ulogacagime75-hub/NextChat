import { NextRequest, NextResponse } from "next/server";
import { phoneOnly } from "../../account/site";
import { unavailable } from "../../account/gateways";
import { ticketValid } from "../../account/server";

// No model, upstream URL, credential or deployment-specific configuration.
const UI_CONFIG = {
  needCode: false,
  hideUserApiKey: true,
  disableGPT4: false,
  hideBalanceQuery: true,
  disableFastLink: true,
  customModels: "",
  defaultModel: "",
  visionModels: "",
};

declare global {
  type DangerConfig = typeof UI_CONFIG;
}

async function handle(req: NextRequest) {
  if (phoneOnly()) return unavailable();
  const ok = ticketValid(req.cookies.get("nc-api")?.value ?? "");
  return NextResponse.json(ok ? UI_CONFIG : {}, {
    status: ok ? 200 : 401,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const GET = handle;
export const POST = handle;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
