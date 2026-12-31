// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { translatorFor } from "../i18n/catalog";
import { t } from "../i18n/language";
import { LANGUAGES } from "../i18n/languages";
import type { Schedule } from "../protocol";
import { countdownWords, dayOfMonthAt, maxDayOfMonth, monthAt, monthName, DAY_MS, formatDayOfMonth, formatMonthDay, formatTimeOfDay, HOUR_MS, MINUTE_MS, formatInstant, scheduleShort, instantInputValue, parseInstantInput, parseTimeInput, scheduleWords, taskZone, timeInputValue, WINDOW_ZONE } from "./scheduleText";

const MINUTE = MINUTE_MS;
const HOUR = HOUR_MS;
const DAY = DAY_MS;

it.each<[Schedule, string]>([
  [{ kind: "hourly", minute: 15 }, t("scheduledTasks.scheduleWords.hourly", { minute: 15 })],
  [{ kind: "daily", time: { hour: 9, minute: 5 } }, t("scheduledTasks.scheduleWords.daily", { time: "9:05 AM" })],
  [{ kind: "weekdays", time: { hour: 18, minute: 0 } }, t("scheduledTasks.scheduleWords.weekdays", { time: "6:00 PM" })],
  [{ kind: "weekly", time: { hour: 7, minute: 30 }, days: ["sunday", "monday", "wednesday"] }, t("scheduledTasks.scheduleWords.weekly", { days: "Mon, Wed, and Sun", time: "7:30 AM" })],
  [{ kind: "monthly", day: 15, time: { hour: 9, minute: 0 } }, t("scheduledTasks.scheduleWords.monthly", { day: "15", time: "9:00 AM" })],
  [{ kind: "monthly", day: 31, time: { hour: 18, minute: 30 } }, t("scheduledTasks.scheduleWords.monthly", { day: "31", time: "6:30 PM" })],
  [{ kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 0 } }, t("scheduledTasks.scheduleWords.yearly", { date: "March 15", time: "9:00 AM" })],
  [{ kind: "yearly", month: 2, day: 29, time: { hour: 18, minute: 30 } }, t("scheduledTasks.scheduleWords.yearly", { date: "February 29", time: "6:30 PM" })],
  [{ kind: "manual" }, t("scheduledTasks.scheduleWords.manual")],
  [{ kind: "once", run_at: new Date(2026, 11, 24, 20, 0).getTime() }, t("scheduledTasks.scheduleWords.once", { time: "Thu, Dec 24, 2026, 8:00 PM" })],
])("words %j as %s", (schedule, words) => {
  expect(scheduleWords(t, "en", schedule)).toBe(words);
});

it("reads back the time and the local date and time an input holds, and nothing that is not one", () => {
  expect(parseTimeInput(timeInputValue({ hour: 7, minute: 3 }))).toEqual({ hour: 7, minute: 3 });
  expect(parseTimeInput("24:00")).toBeUndefined();
  expect(parseTimeInput("")).toBeUndefined();
  const at = new Date(2027, 1, 28, 23, 59).getTime();
  expect(parseInstantInput(instantInputValue(at))).toBe(at);
  expect(parseInstantInput("2027-02-30T10:00")).toBeUndefined();
  expect(parseInstantInput("")).toBeUndefined();
});

it("takes the daemon's zone, named where the window's differs, and the window's where it names none or one unknown", () => {
  expect(taskZone("Europe/Berlin", "Asia/Tokyo")).toEqual({ zone: "Europe/Berlin", named: true });
  expect(taskZone("Asia/Tokyo", "Asia/Tokyo")).toEqual({ zone: "Asia/Tokyo", named: false });
  expect(taskZone(null, "Asia/Tokyo")).toBe(WINDOW_ZONE);
  expect(taskZone("Not/AZone", "Asia/Tokyo")).toBe(WINDOW_ZONE);
});

it("writes an instant in the daemon's zone, with the zone's name where it is named", () => {
  const at = Date.UTC(2026, 10, 20, 8, 0);
  expect(formatInstant("en", at, { zone: "Europe/Berlin", named: true })).toBe("Fri, Nov 20, 2026, 9:00 AM GMT+1");
  expect(formatInstant("en", at, { zone: "Asia/Tokyo", named: false })).toBe("Fri, Nov 20, 2026, 5:00 PM");
  expect(scheduleWords(t, "en", { kind: "once", run_at: at }, { zone: "Europe/Berlin", named: false })).toBe(t("scheduledTasks.scheduleWords.once", { time: "Fri, Nov 20, 2026, 9:00 AM" }));
});

it("reads a date and time input in the daemon's zone, across daylight saving changes as the daemon does", () => {
  const berlin = Date.UTC(2026, 10, 20, 8, 0);
  expect(instantInputValue(berlin, "Europe/Berlin")).toBe("2026-11-20T09:00");
  expect(parseInstantInput("2026-11-20T09:00", "Europe/Berlin")).toBe(berlin);
  // A time the spring change skips is as far past the change: 02:30 is 03:30 EDT.
  expect(parseInstantInput("2026-03-08T02:30", "America/New_York")).toBe(Date.UTC(2026, 2, 8, 7, 30));
  // A time the autumn change repeats is its first occurrence, still EDT.
  expect(parseInstantInput("2026-11-01T01:30", "America/New_York")).toBe(Date.UTC(2026, 10, 1, 5, 30));
  expect(parseInstantInput("2026-02-30T10:00", "Europe/Berlin")).toBeUndefined();
});

it.each<[Schedule, string]>([
  [{ kind: "hourly", minute: 5 }, t("scheduledTasks.scheduleShort.hourly", { minute: "05" })],
  [{ kind: "daily", time: { hour: 8, minute: 0 } }, t("scheduledTasks.scheduleShort.daily", { time: "8:00 AM" })],
  [{ kind: "weekdays", time: { hour: 17, minute: 30 } }, t("scheduledTasks.scheduleShort.weekdays", { time: "5:30 PM" })],
  [{ kind: "weekly", time: { hour: 9, minute: 30 }, days: ["friday", "monday", "wednesday"] }, t("scheduledTasks.scheduleShort.weekly", { days: "Mon, Wed, Fri", time: "9:30 AM" })],
  [{ kind: "monthly", day: 15, time: { hour: 9, minute: 0 } }, t("scheduledTasks.scheduleShort.monthly", { day: "15", time: "9:00 AM" })],
  [{ kind: "manual" }, t("scheduledTasks.scheduleShort.manual")],
  [{ kind: "once", run_at: new Date(2026, 10, 21, 4, 7).getTime() }, "Nov 21, 4:07 AM"],
])("writes %j in a few words as %s", (schedule, words) => {
  expect(scheduleShort(t, "en", schedule)).toBe(words);
});

it("writes an hourly schedule on the hour as its own text in every language", () => {
  for (const language of LANGUAGES) {
    const words = translatorFor(language);
    expect(scheduleShort(words, language, { kind: "hourly", minute: 0 }), language).toBe(words("scheduledTasks.scheduleShort.hourlyOnTheHour"));
  }
});

it("writes an hourly schedule past the hour with its minute as two digits in every language", () => {
  for (const language of LANGUAGES) {
    const words = translatorFor(language);
    for (const [minute, digits] of [[5, "05"], [15, "15"], [59, "59"]] as const) {
      const text = scheduleShort(words, language, { kind: "hourly", minute });
      expect(text, `${language} ${minute}`).toContain(digits);
      expect(text, `${language} ${minute}`).not.toBe(words("scheduledTasks.scheduleShort.hourlyOnTheHour"));
    }
  }
});

it("writes the Arabic hourly short text with no colon, so no digit group has to keep its place in a right-to-left line", () => {
  for (const minute of [0, 5, 15, 45]) {
    expect(scheduleShort(translatorFor("ar"), "ar", { kind: "hourly", minute }), `ar ${minute}`).not.toContain(":");
  }
});

it("writes a schedule in a few words in the language's own days and times", () => {
  const zh = translatorFor("zh-CN");
  expect(scheduleShort(zh, "zh-CN", { kind: "weekly", time: { hour: 9, minute: 30 }, days: ["monday", "wednesday"] })).toBe(zh("scheduledTasks.scheduleShort.weekly", { days: "周一、周三", time: formatTimeOfDay("zh-CN", { hour: 9, minute: 30 }) }));
});

it("writes a monthly schedule's day and time through the catalog in the language's own forms", () => {
  const zh = translatorFor("zh-CN");
  const nine = { hour: 9, minute: 0 };
  expect(scheduleShort(zh, "zh-CN", { kind: "monthly", day: 15, time: nine })).toBe(zh("scheduledTasks.scheduleShort.monthly", { day: "15日", time: formatTimeOfDay("zh-CN", nine) }));
  expect(scheduleWords(zh, "zh-CN", { kind: "monthly", day: 15, time: nine })).toBe(zh("scheduledTasks.scheduleWords.monthly", { day: "15日", time: formatTimeOfDay("zh-CN", nine) }));
  expect(scheduleShort(zh, "zh-CN", { kind: "monthly", day: 15, time: nine })).toContain("15日");
});

it("lists a weekly schedule's days in week order as a narrow list in the language's own conjunction", () => {
  const days = ["friday", "monday", "wednesday"] as const;
  expect(scheduleShort(t, "en", { kind: "weekly", time: { hour: 9, minute: 0 }, days: [...days] })).toBe(t("scheduledTasks.scheduleShort.weekly", { days: "Mon, Wed, Fri", time: "9:00 AM" }));
  const zh = translatorFor("zh-CN");
  expect(scheduleShort(zh, "zh-CN", { kind: "weekly", time: { hour: 9, minute: 0 }, days: [...days] })).toBe(zh("scheduledTasks.scheduleShort.weekly", { days: "周一、周三、周五", time: formatTimeOfDay("zh-CN", { hour: 9, minute: 0 }) }));
});

it("writes a day of the month as the language writes one, and finds the day a moment falls on in a zone", () => {
  expect(formatDayOfMonth("en", 29)).toBe("29");
  expect(formatDayOfMonth("zh-CN", 15)).toBe("15日");
  expect(formatDayOfMonth("ja", 31)).toBe("31日");
  expect(formatDayOfMonth("ko", 1)).toBe("1일");
  expect(dayOfMonthAt(Date.UTC(2026, 10, 19, 23, 0), "Asia/Tokyo")).toBe(20);
  expect(dayOfMonthAt(Date.UTC(2026, 10, 19, 23, 0), "UTC")).toBe(19);
});

describe("countdown", () => {
  const now = Date.UTC(2026, 10, 19, 10, 0);
  const left = (ms: number) => countdownWords(t, "en", now + ms, now);
  it("names only the largest unit where one is asked for", () => {
    const short = (ms: number) => countdownWords(t, "en", now + ms, now, 1);
    expect(short(3 * DAY + 4 * HOUR)).toBe(t("scheduledTasks.countdown.in", { duration: "3 days" }));
    expect(short(2 * HOUR + 15 * MINUTE)).toBe(t("scheduledTasks.countdown.in", { duration: "2 hr" }));
    expect(short(45 * MINUTE)).toBe(t("scheduledTasks.countdown.in", { duration: "45 min" }));
    expect(short(30_000)).toBe(t("scheduledTasks.countdown.soon"));
  });
  it("names the larger two of days, hours and minutes, rounded down", () => {
    expect(left(3 * DAY + 4 * HOUR + 59 * MINUTE)).toBe(t("scheduledTasks.countdown.in", { duration: "3 days 4 hr" }));
    expect(left(3 * DAY)).toBe(t("scheduledTasks.countdown.in", { duration: "3 days" }));
    expect(left(2 * HOUR + 15 * MINUTE + 59_000)).toBe(t("scheduledTasks.countdown.in", { duration: "2 hr 15 min" }));
    expect(left(HOUR)).toBe(t("scheduledTasks.countdown.in", { duration: "1 hr" }));
    expect(left(45 * MINUTE)).toBe(t("scheduledTasks.countdown.in", { duration: "45 min" }));
    expect(left(MINUTE)).toBe(t("scheduledTasks.countdown.in", { duration: "1 min" }));
  });
  it("says under a minute in the language's own words", () => {
    const zh = translatorFor("zh-CN");
    expect(countdownWords(zh, "zh-CN", now + 30_000, now)).toBe(zh("scheduledTasks.countdown.soon"));
    expect(countdownWords(zh, "zh-CN", now + 30_000, now, 1)).toBe(zh("scheduledTasks.countdown.soon"));
  });
  it("says under a minute for anything less, including a time already past", () => {
    expect(left(MINUTE - 1)).toBe(t("scheduledTasks.countdown.soon"));
    expect(left(0)).toBe(t("scheduledTasks.countdown.soon"));
    expect(left(-5 * MINUTE)).toBe(t("scheduledTasks.countdown.soon"));
  });
});

it("writes a yearly schedule in a few words for a narrow row", () => {
  expect(scheduleShort(t, "en", { kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 0 } })).toBe(t("scheduledTasks.scheduleShort.yearly", { date: "Mar 15", time: "9:00 AM" }));
  expect(scheduleShort(t, "en", { kind: "yearly", month: 12, day: 31, time: { hour: 23, minute: 5 } })).toBe(t("scheduledTasks.scheduleShort.yearly", { date: "Dec 31", time: "11:05 PM" }));
  expect(scheduleShort(t, "en", { kind: "yearly", month: 2, day: 29, time: { hour: 9, minute: 0 } })).toBe(t("scheduledTasks.scheduleShort.yearly", { date: "Feb 29", time: "9:00 AM" }));
});

it("writes a yearly schedule's date through the catalog in the language's own forms", () => {
  const nine = { hour: 9, minute: 0 };
  const schedule: Schedule = { kind: "yearly", month: 3, day: 15, time: nine };
  for (const language of LANGUAGES) {
    const translate = translatorFor(language);
    const words = scheduleWords(translate, language, schedule);
    const short = scheduleShort(translate, language, schedule);
    expect(words, language).not.toContain("{");
    expect(short, language).not.toContain("{");
    expect(words, language).toContain(formatTimeOfDay(language, nine));
    expect(short, language).toContain(formatTimeOfDay(language, nine));
    expect(words, language).not.toBe(scheduleWords(translate, language, { kind: "yearly", month: 4, day: 15, time: nine }));
    expect(words, language).not.toBe(scheduleWords(translate, language, { kind: "yearly", month: 3, day: 16, time: nine }));
  }
  const zh = translatorFor("zh-CN");
  expect(scheduleWords(zh, "zh-CN", schedule)).toContain("3月15日");
  expect(scheduleShort(zh, "zh-CN", schedule)).toContain("3月15日");
});

it("names the months in the language, and the most days each has in any year", () => {
  expect(monthName("en", 1)).toBe("January");
  expect(monthName("en", 12)).toBe("December");
  expect(monthName("zh-CN", 3)).toBe("三月");
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(maxDayOfMonth)).toEqual([31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
  expect(monthAt(Date.UTC(2026, 10, 19, 23, 0), "Asia/Tokyo")).toBe(11);
  expect(monthAt(Date.UTC(2026, 11, 31, 20, 0), "Asia/Tokyo")).toBe(1);
  expect(monthAt(Date.UTC(2026, 11, 31, 20, 0), "UTC")).toBe(12);
});

it("writes a month and day as the language does, without a year, 29 February included", () => {
  expect(formatMonthDay("en", 2, 29, "long")).toBe("February 29");
  expect(formatMonthDay("en", 2, 28, "long")).toBe("February 28");
  expect(formatMonthDay("en", 3, 15, "short")).toBe("Mar 15");
  expect(formatMonthDay("ja", 2, 29, "long")).toBe("2月29日");
  expect(formatMonthDay("de", 2, 29, "long")).toContain("29");
  expect(formatMonthDay("de", 2, 29, "long")).not.toBe(formatMonthDay("en", 2, 29, "long"));
});
