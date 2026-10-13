// Next daily run time for "HH:MM" in UTC (used by scripts/scheduler.mjs and the tests).
export function nextDailyRun(now, hhmmUtc) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmmUtc ?? "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`Invalid time "${hhmmUtc}", expected HH:MM (UTC)`);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(m[1]), Number(m[2])));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}
