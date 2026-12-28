import { describe, expect, it } from "vitest";
import { endOfDay, isIsoDate, isoDateFromDb, parseLocalDate, startOfDay, toIsoDate } from "@/app/lib/dates";

// Every calendar day from `fromYear` to `toYear` (inclusive) as "YYYY-MM-DD", generated independently of app/lib
function everyDay(fromYear: number, toYear: number): string[] {
    const days: string[] = [];
    const pad = (n: number) => String(n).padStart(2, "0");
    for (let year = fromYear; year <= toYear; year++) {
        const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
        const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        lengths.forEach((length, month) => {
            for (let day = 1; day <= length; day++) days.push(`${year}-${pad(month + 1)}-${pad(day)}`);
        });
    }
    return days;
}

describe("parseLocalDate", () => {
    it("reads YYYY-MM-DD as local midnight of that day", () => {
        const date = parseLocalDate("2026-10-13");
        expect([date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()]).toEqual([2026, 9, 13, 0, 0]);
    });

    it("keeps the calendar date of a timestamp instead of converting its time zone", () => {
        // 23:59 UTC is already the next day in Colombo, but the business date written is the 13th
        expect(toIsoDate(parseLocalDate("2026-10-13T23:59:00Z"))).toBe("2026-10-13");
    });

    it("gives an invalid date for text that is not a date", () => {
        expect(Number.isNaN(parseLocalDate("abc").getTime())).toBe(true);
    });

    it("treats an empty string as now", () => {
        const before = Date.now();
        const parsed = parseLocalDate("").getTime();
        expect(parsed).toBeGreaterThanOrEqual(before);
        expect(parsed).toBeLessThanOrEqual(Date.now());
    });
});

describe("isIsoDate", () => {
    it.each(["2026-10-13", "2028-02-29", "2000-02-29", "1000-01-01", "9999-12-31", "2026-01-01", "2026-12-31"])(
        "accepts %s",
        (value) => expect(isIsoDate(value)).toBe(true)
    );

    it.each([
        "2026-02-29", "1900-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10", "2026-10-00", "2026-10-32",
        "0999-12-31", "2026-1-13", "26-10-13", " 2026-10-13", "2026-10-13 ", "2026-10-13\n", "2026/10/13",
        "2026-10-13T00:00:00", "", "today",
    ])("rejects %j", (value) => expect(isIsoDate(value)).toBe(false));

    it.each([null, undefined, 20261013, true, new Date(2026, 9, 13), ["2026-10-13"], { date: "2026-10-13" }])(
        "rejects the non-string %j",
        (value) => expect(isIsoDate(value)).toBe(false)
    );
});

describe("startOfDay and endOfDay", () => {
    it("bracket the whole local day", () => {
        const noon = new Date(2026, 9, 13, 12, 34, 56, 789);
        expect(startOfDay(noon)).toEqual(new Date(2026, 9, 13, 0, 0, 0, 0));
        expect(endOfDay(noon)).toEqual(new Date(2026, 9, 13, 23, 59, 59, 999));
    });

    it("default to today", () => {
        const today = new Date();
        expect(toIsoDate(startOfDay())).toBe(toIsoDate(today));
        expect(toIsoDate(endOfDay())).toBe(toIsoDate(today));
        expect(endOfDay().getTime() - startOfDay().getTime()).toBe(86_400_000 - 1);
    });

    it("do not change the date they are given", () => {
        const date = new Date(2026, 9, 13, 12);
        startOfDay(date);
        endOfDay(date);
        expect(date).toEqual(new Date(2026, 9, 13, 12));
    });
});

describe("toIsoDate", () => {
    it("pads the month and day", () => {
        expect(toIsoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
        expect(toIsoDate(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    });
});

describe("isoDateFromDb", () => {
    it("takes the date part of a string", () => {
        expect(isoDateFromDb("2026-10-13")).toBe("2026-10-13");
        expect(isoDateFromDb("2026-10-13 00:00:00")).toBe("2026-10-13");
    });

    it("reads a Date as the UTC midnight that Drizzle hands over for a DATE column", () => {
        expect(isoDateFromDb(new Date("2026-10-13"))).toBe("2026-10-13");
    });
});

describe("date properties over every day of 1999-2031", () => {
    const days = everyDay(1999, 2031);

    it("covers the expected number of days", () => {
        // 33 years, 8 of them leap years (2000, 2004 ... 2028)
        expect(days).toHaveLength(33 * 365 + 8);
    });

    it("accepts every real date and reads it back unchanged", () => {
        const mismatches = days.filter((day) => !isIsoDate(day) || toIsoDate(parseLocalDate(day)) !== day);
        expect(mismatches).toEqual([]);
    });

    it("reads every DATE value from the database as the same day", () => {
        const mismatches = days.filter((day) => isoDateFromDb(new Date(day)) !== day);
        expect(mismatches).toEqual([]);
    });

    it("rejects day 0 and the day after each month's last day", () => {
        const pad = (n: number) => String(n).padStart(2, "0");
        const invalid: string[] = [];
        for (let year = 1999; year <= 2031; year++) {
            for (let month = 1; month <= 12; month++) {
                const length = new Date(year, month, 0).getDate();
                invalid.push(`${year}-${pad(month)}-00`, `${year}-${pad(month)}-${pad(length + 1)}`);
            }
        }
        expect(invalid.filter((day) => isIsoDate(day))).toEqual([]);
    });

    it("parses each day to a local midnight about a day after the previous one", () => {
        // Not always exactly 24 hours: on 15 April 2006 Sri Lanka moved from UTC+6 to UTC+5:30, a 24.5-hour day.
        // Day arithmetic (periods.daysBetween) rounds, so such days still count as one.
        const gaps = days.slice(1).filter((day, i) => {
            const parsed = parseLocalDate(day);
            const hours = (parsed.getTime() - parseLocalDate(days[i]).getTime()) / 3_600_000;
            return parsed.getHours() !== 0 || parsed.getMinutes() !== 0 || hours < 23 || hours > 25;
        });
        expect(gaps).toEqual([]);
    });
});
