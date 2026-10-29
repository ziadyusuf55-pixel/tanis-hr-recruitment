/**
 * Background work is authoritative only in the production runtime by default.
 * Development previews can point to the same database and Slack configuration,
 * so they must opt in explicitly rather than emitting duplicate job work/alerts.
 */
export function shouldRunHourlyJobs(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RUN_JOBS === "true") return true;
  if (env.RUN_JOBS === "false") return false;
  return env.NODE_ENV === "production";
}
