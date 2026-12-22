export const IST_TIMEZONE = "Asia/Kolkata";

const MINUTES_PER_DAY = 24 * 60;

const kolkataTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface RestaurantHoursInput {
  isOpen: unknown;
  openTimeMinutes: unknown;
  closeTimeMinutes: unknown;
}

/**
 * Returns the minute of the day [0, 1439] for the given instant in Asia/Kolkata,
 * or null if the Date is invalid.
 */
export function getKolkataMinutesOfDay(clock: Date): number | null {
  if (!(clock instanceof Date) || !Number.isFinite(clock.getTime())) {
    return null;
  }
  const parts = kolkataTimeFormatter.formatToParts(clock);
  const hourStr = parts.find((p) => p.type === "hour")?.value;
  const minuteStr = parts.find((p) => p.type === "minute")?.value;
  if (hourStr === undefined || minuteStr === undefined) {
    return null;
  }
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return hour * 60 + minute;
}

function isValidMinuteOfDay(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < MINUTES_PER_DAY
  );
}

/**
 * Checks whether `clock` falls within `[openTimeMinutes, closeTimeMinutes)` in Asia/Kolkata.
 * Supports overnight windows (e.g. 18:00-02:00 where openTimeMinutes > closeTimeMinutes).
 * Fails closed: invalid clock, null/invalid bounds, or ambiguous equal bounds return false.
 */
export function isWithinOpenHours(
  openTimeMinutes: unknown,
  closeTimeMinutes: unknown,
  clock: Date
): boolean {
  if (!isValidMinuteOfDay(openTimeMinutes) || !isValidMinuteOfDay(closeTimeMinutes)) {
    return false;
  }
  if (openTimeMinutes === closeTimeMinutes) {
    return false;
  }
  const nowMinutes = getKolkataMinutesOfDay(clock);
  if (nowMinutes === null) {
    return false;
  }

  if (openTimeMinutes < closeTimeMinutes) {
    // Daytime window, e.g. 10:00-23:00
    return nowMinutes >= openTimeMinutes && nowMinutes < closeTimeMinutes;
  }

  // Overnight window, e.g. 18:00-02:00
  return nowMinutes >= openTimeMinutes || nowMinutes < closeTimeMinutes;
}

/**
 * Checks whether a restaurant is currently open for orders at `clock` in Asia/Kolkata.
 * Both `isOpen === true` and matching open hours are required. Unknown data = closed.
 */
export function isRestaurantOpen(
  restaurant: RestaurantHoursInput | null | undefined,
  clock: Date
): boolean {
  if (!restaurant || typeof restaurant !== "object") {
    return false;
  }
  if (restaurant.isOpen !== true) {
    return false;
  }
  return isWithinOpenHours(
    restaurant.openTimeMinutes,
    restaurant.closeTimeMinutes,
    clock
  );
}
