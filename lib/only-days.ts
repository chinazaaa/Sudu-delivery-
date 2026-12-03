const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The weekdays an item is limited to, as numbers. Empty means any day. */
export function onlyDaysOf(value: string | null | undefined): number[] {
  return String(value ?? "")
    .split(",")
    .map((one) => one.trim())
    // An empty string is no day at all, and Number("") is 0, which is Sunday.
    .filter((one) => /^[0-6]$/.test(one))
    .map((one) => Number(one));
}

/** "Thursdays", or "Fridays and Saturdays". Empty where there is no limit. */
export function onlyDaysSaid(value: string | null | undefined): string {
  const days = onlyDaysOf(value).map((one) => `${NAMES[one]}s`);
  if (days.length === 0) return "";
  if (days.length === 1) return days[0];
  return `${days.slice(0, -1).join(", ")} and ${days[days.length - 1]}`;
}

/** Whether a delivery date, "2026-12-03", falls on one of the item's days. */
export function allowedOn(value: string | null | undefined, isoDate: string): boolean {
  const days = onlyDaysOf(value);
  if (days.length === 0) return true;
  // Midday UTC, so the date cannot slip a day whichever way the clock runs.
  return days.includes(new Date(`${isoDate.slice(0, 10)}T12:00:00Z`).getUTCDay());
}

/** "Thursday", or "Friday or Saturday": one delivery, so the singular. */
export function onlyDaysOr(value: string | null | undefined): string {
  const days = onlyDaysOf(value).map((one) => NAMES[one]);
  if (days.length <= 1) return days[0] ?? "";
  return `${days.slice(0, -1).join(", ")} or ${days[days.length - 1]}`;
}
