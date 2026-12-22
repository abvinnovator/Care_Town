// Date and time helpers, in clinic time.
//
// Every site in the town works in local clinic time (India, Asia/Kolkata). Dates are
// "YYYY-MM-DD" strings and times are "HH:MM" strings. Arithmetic uses whole minutes on a
// naive calendar (UTC under the hood), so no daylight-saving or host time zone can shift
// a slot. The model has no clock: every read action returns today's date from here.

export const TIME_ZONE = "Asia/Kolkata";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Check a "YYYY-MM-DD" string names a real calendar date.
 *
 * :param date: The string to check.
 * :return: True for a real date.
 */
export function isDate(date) {
  const match = DATE_RE.exec(String(date || ""));
  if (!match) {
    return false;
  }
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return value.toISOString().slice(0, 10) === date;
}

/**
 * Check a "HH:MM" 24-hour time string.
 *
 * :param time: The string to check.
 * :return: True for a valid time.
 */
export function isTime(time) {
  return TIME_RE.test(String(time || ""));
}

/**
 * Turn a date and time into whole minutes on the naive calendar.
 *
 * :param date: "YYYY-MM-DD".
 * :param time: "HH:MM", default midnight.
 * :return: Minutes since 1970-01-01 00:00.
 */
export function toMinutes(date, time = "00:00") {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh, mm) / 60000;
}

/**
 * Turn minutes on the naive calendar back into a date and time.
 *
 * :param minutes: Minutes since 1970-01-01 00:00.
 * :return: {date, time}.
 */
export function fromMinutes(minutes) {
  const iso = new Date(minutes * 60000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * Add whole days to a date.
 *
 * :param date: "YYYY-MM-DD".
 * :param days: Days to add, may be negative.
 * :return: The new "YYYY-MM-DD".
 */
export function addDays(date, days) {
  return fromMinutes(toMinutes(date) + days * 1440).date;
}

/**
 * Count whole days from one date to another.
 *
 * :param from: "YYYY-MM-DD".
 * :param to: "YYYY-MM-DD".
 * :return: Days, negative when to is earlier.
 */
export function daysBetween(from, to) {
  return Math.round((toMinutes(to) - toMinutes(from)) / 1440);
}

/**
 * Give the weekday number of a date.
 *
 * :param date: "YYYY-MM-DD".
 * :return: 0 for Sunday to 6 for Saturday.
 */
export function weekday(date) {
  return new Date(toMinutes(date) * 60000).getUTCDay();
}

/**
 * Give a short weekday name.
 *
 * :param day: 0 for Sunday to 6 for Saturday.
 * :return: Such as "Wed".
 */
export function weekdayName(day) {
  return WEEKDAYS[day];
}

/**
 * Give a readable date, such as "Wed 16 Dec 2026".
 *
 * :param date: "YYYY-MM-DD".
 * :return: The readable date.
 */
export function readableDate(date) {
  const [y, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[weekday(date)]} ${d} ${MONTHS[m - 1]} ${y}`;
}

/**
 * Give a readable date and time, such as "Wed 16 Dec 2026, 07:15".
 *
 * :param minutes: Minutes on the naive calendar.
 * :return: The readable moment.
 */
export function readableMoment(minutes) {
  const { date, time } = fromMinutes(minutes);
  return `${readableDate(date)}, ${time}`;
}

/**
 * Give "now" in clinic time.
 *
 * :param clock: A Date, default the real clock. Tests pass a fixed one.
 * :return: {date, time, minutes, readable}.
 */
export function clinicNow(clock = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(clock);
  const part = (type) => parts.find((p) => p.type === type).value;
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  const time = `${part("hour")}:${part("minute")}`;
  return { date, time, minutes: toMinutes(date, time), readable: `${readableDate(date)}, ${time}` };
}

/**
 * Give a list of weekday numbers as names, such as "Mon, Tue, Thu".
 *
 * :param days: Weekday numbers.
 * :return: The names joined by commas.
 */
export function weekdayList(days) {
  return [...days].sort((a, b) => a - b).map(weekdayName).join(", ");
}
