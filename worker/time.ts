// Wall-clock helpers for recurring sessions ("every weekday at 8 PM Indiana time").

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function parts(date: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, ss: +p.second };
}

function offsetMs(date: Date, tz: string) {
  const p = parts(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of a local wall time in `tz` (month is 1-based; day may overflow). */
function wallToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string) {
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  let t = naive;
  // Two passes settle the offset across DST transitions.
  for (let i = 0; i < 2; i++) t = naive - offsetMs(new Date(t), tz);
  return new Date(t);
}

/**
 * Next time a session should fire, strictly after `after`.
 * One-off sessions fire once at `at`; returns null once that has passed.
 */
export function nextOccurrence(
  at: string,
  repeat: { freq: "daily" | "weekly"; byDay?: string[]; until?: string } | undefined,
  tz: string,
  after: Date,
): Date | null {
  const first = new Date(at);
  if (first > after) return first;
  if (!repeat) return null;
  const f = parts(first, tz);
  const firstDay = DAYS[new Date(Date.UTC(f.y, f.m - 1, f.d)).getUTCDay()];
  const days = repeat.byDay?.length ? repeat.byDay : repeat.freq === "weekly" ? [firstDay] : DAYS;
  const start = parts(after, tz);
  for (let i = 0; i < 15; i++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + i));
    const dateStr = day.toISOString().slice(0, 10);
    if (repeat.until && dateStr > repeat.until) return null;
    if (!days.includes(DAYS[day.getUTCDay()])) continue;
    const t = wallToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), f.hh, f.mm, tz);
    if (t > after) return t;
  }
  return null;
}
