/** Public readiness body (F3): status and database only; detail stays in server logs. */
export function healthBody(database: "ok" | "unreachable", startedAt: number) {
  return {
    status: database === "ok" ? ("ok" as const) : ("unhealthy" as const),
    database,
    latencyMs: Date.now() - startedAt,
    uptimeSeconds: Math.round(process.uptime()),
  };
}
