const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export { WEEKDAYS };

/** The local date (YYYY-MM-DD), time (HH:MM) and weekday of `now` in a time zone. */
export function localParts(now: Date, timeZone: string): { date: string; time: string; weekday: Weekday } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    weekday: parts.weekday as Weekday,
  };
}

/** True when local time falls in "HH:MM-HH:MM", including ranges that cross midnight. */
export function inQuietHours(now: Date, range: string | null, timeZone: string): boolean {
  if (!range) return false;
  const [from, to] = range.split("-") as [string, string];
  const t = localParts(now, timeZone).time;
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** The working day before a local date: Friday for a Monday. */
export function previousWorkday(date: string, days: readonly Weekday[]): string {
  const day = new Date(`${date}T12:00:00Z`);
  for (let i = 0; i < 7; i++) {
    day.setUTCDate(day.getUTCDate() - 1);
    if (!days.length || days.includes(WEEKDAYS[day.getUTCDay()]!)) break;
  }
  return day.toISOString().slice(0, 10);
}

/** Today's local date when a once-a-day job is due now, else null. Runs late if the Mac was asleep. */
export function dueToday(now: Date, time: string, timeZone: string, lastRun: string | undefined, days: readonly Weekday[]): string | null {
  const local = localParts(now, timeZone);
  if (lastRun === local.date || !days.includes(local.weekday)) return null;
  return local.time >= time ? local.date : null;
}
