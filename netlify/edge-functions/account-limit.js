// Rate limiting only. Don't inspect, consume, copy or log the request body.
export default async function accountLimit(_request, context) {
  return context.next();
}

export const config = {
  path: "/api/account",
  rateLimit: {
    windowLimit: 40,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
