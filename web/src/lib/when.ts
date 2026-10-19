/**
 * An entry's time as a log stamp, in local time: "2026-10-08 · 23:56 EDT".
 *
 * Stamps used to be UTC ("2026-10-09 · 03:56Z"), which put an evening entry
 * on the next day — disagreeing with its own Sol, the calendar and the
 * telemetry heatmap, which all go by local days.
 */
const fmt = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

export function stamp(d: Date | string): string {
  const p = Object.fromEntries(fmt.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} · ${p.hour}:${p.minute} ${p.timeZoneName ?? ""}`.trim();
}

/** Just the local date, "2026-10-08". */
export const localDay = (d: Date | string) => new Date(d).toLocaleDateString("en-CA");
