// Independent from sign-in so background synchronization cannot exhaust its budget.
export default async function syncLimit(_request, context) {
  return context.next();
}
export const config = {
  path: "/api/account/sync",
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
