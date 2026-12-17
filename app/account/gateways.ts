// This branch only serves authenticated local chat storage. No domain, header,
// legacy access code or environment flag can enable an upstream service.
export function externalServicesEnabled(): boolean {
  return false;
}
export function unavailable() {
  return Response.json(
    { error: "External services disabled" },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}
