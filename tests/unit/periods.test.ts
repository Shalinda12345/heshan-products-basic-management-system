import { describe, expect, it } from "vitest";
import { parseLocalDate, toIsoDate } from "@/app/lib/dates";
import {
    PERIOD_PRESETS, addDays, daysBetween, describeRange, presetRange, previousPeriod, rangeDays, samePeriodBefore,
    weekContaining, type DateRange, type PeriodPreset,
} from "@/app/lib/periods";
import { createRandom } from "../helpers/random";

const range = (from: string, to: string): DateRange => ({ from, to });
const day = (iso: string) => parseLocalDate(iso);
const iso = (date: Date) => toIsoDate(date);

describe("addDays", () => {
    it("moves across month, year and leap-day boundaries", () => {
        expect(iso(addDays(day("2026-10-31"), 1))).toBe("2026-11-01");
        expect(iso(addDays(day("2026-12-31"), 1))).toBe("2027-01-01");
        expect(iso(addDays(day("2028-02-28"), 1))).toBe("2028-02-29");
        expect(iso(addDays(day("2026-03-01"), -1))).toBe("2026-02-28");
        expect(iso(addDays(day("2026-10-13"), 0))).toBe("2026-10-13");
    });

    it("returns local midnight even when given a time of day", () => {
        expect(addDays(new Date(2026, 9, 13, 18, 45), 1)).toEqual(new Date(2026, 9, 14));
    });
});

describe("weekContaining", () => {
    it.each([
        ["2026-10-12", "2026-10-12", "2026-10-18"], // Monday
        ["2026-10-13", "2026-10-12", "2026-10-18"], // Tuesday
        ["2026-10-18", "2026-10-12", "2026-10-18"], // Sunday belongs to the week before it
        ["2026-01-01", "2025-12-29", "2026-01-04"], // across the new year
        ["2028-03-01", "2028-02-28", "2028-03-05"], // across a leap day
    ])("the week of %s runs from Monday %s to Sunday %s", (date, start, end) => {
        const week = weekContaining(day(date));
        expect([iso(week.start), iso(week.end)]).toEqual([start, end]);
    });
});

describe("daysBetween and rangeDays", () => {
    it("counts whole days", () => {
        expect(daysBetween(day("2026-10-01"), day("2026-10-31"))).toBe(30);
        expect(daysBetween(day("2026-10-31"), day("2026-10-01"))).toBe(-30);
        expect(daysBetween(new Date(2026, 9, 13, 23), new Date(2026, 9, 14, 1))).toBe(0);
    });

    it("counts a day as one even when the clocks changed during it", () => {
        // 15 April 2006: Sri Lanka moved from UTC+6 to UTC+5:30, so that day lasted 24.5 hours
        expect(daysBetween(day("2006-04-15"), day("2006-04-16"))).toBe(1);
        expect(rangeDays(range("2006-04-01", "2006-04-30"))).toBe(30);
        expect(previousPeriod(range("2006-04-16", "2006-04-16"))).toEqual(range("2006-04-15", "2006-04-15"));
    });

    it("counts both ends of a range", () => {
        expect(rangeDays(range("2026-10-13", "2026-10-13"))).toBe(1);
        expect(rangeDays(range("2026-10-01", "2026-10-31"))).toBe(31);
        expect(rangeDays(range("2028-02-01", "2028-02-29"))).toBe(29);
        expect(rangeDays(range("2028-01-01", "2028-12-31"))).toBe(366);
        expect(rangeDays(range("2026-01-01", "2026-12-31"))).toBe(365);
    });
});

describe("previousPeriod", () => {
    it.each([
        // Whole calendar months are compared with the same number of whole months before them
        [range("2026-10-01", "2026-10-31"), range("2026-09-01", "2026-09-30")],
        [range("2026-03-01", "2026-03-31"), range("2026-02-01", "2026-02-28")],
        [range("2028-03-01", "2028-03-31"), range("2028-02-01", "2028-02-29")],
        [range("2026-07-01", "2026-09-30"), range("2026-04-01", "2026-06-30")],
        [range("2026-01-01", "2026-12-31"), range("2025-01-01", "2025-12-31")],
        [range("2026-01-01", "2026-01-31"), range("2025-12-01", "2025-12-31")],
        [range("2025-11-01", "2026-10-31"), range("2024-11-01", "2025-10-31")],
        // Anything else: the same number of days just before
        [range("2026-10-01", "2026-10-13"), range("2026-09-18", "2026-09-30")],
        [range("2026-10-15", "2026-10-31"), range("2026-09-28", "2026-10-14")],
        [range("2026-10-13", "2026-10-13"), range("2026-10-12", "2026-10-12")],
        [range("2026-01-01", "2026-01-01"), range("2025-12-31", "2025-12-31")],
        [range("2026-03-01", "2026-03-30"), range("2026-01-30", "2026-02-28")],
    ])("compares %j with %j", (current, expected) => {
        expect(previousPeriod(current)).toEqual(expected);
    });
});

describe("samePeriodBefore", () => {
    it.each([
        ["day", range("2026-10-13", "2026-10-13"), range("2026-10-12", "2026-10-12")],
        ["week", range("2026-10-12", "2026-10-13"), range("2026-10-05", "2026-10-06")],
        ["month", range("2026-10-01", "2026-10-13"), range("2026-09-01", "2026-09-13")],
        // The previous month is shorter: the stretch ends on its last day
        ["month", range("2026-03-01", "2026-03-31"), range("2026-02-01", "2026-02-28")],
        ["month", range("2026-05-31", "2026-05-31"), range("2026-04-30", "2026-04-30")],
        ["month", range("2026-01-01", "2026-01-13"), range("2025-12-01", "2025-12-13")],
        ["year", range("2026-01-01", "2026-10-13"), range("2025-01-01", "2025-10-13")],
        ["year", range("2028-02-01", "2028-02-29"), range("2027-02-01", "2027-02-28")],
    ] as const)("the %s before %j is %j", (unit, current, expected) => {
        expect(samePeriodBefore(current, unit)).toEqual(expected);
    });
});

describe("presetRange", () => {
    const tuesday = new Date(2026, 9, 13, 10);
    const january = new Date(2026, 0, 15, 10);

    it.each([
        ["this_month", tuesday, range("2026-10-01", "2026-10-31")],
        ["last_month", tuesday, range("2026-09-01", "2026-09-30")],
        ["this_quarter", tuesday, range("2026-10-01", "2026-12-31")],
        ["last_quarter", tuesday, range("2026-07-01", "2026-09-30")],
        ["this_year", tuesday, range("2026-01-01", "2026-12-31")],
        ["last_year", tuesday, range("2025-01-01", "2025-12-31")],
        ["last_30_days", tuesday, range("2026-09-14", "2026-10-13")],
        ["last_90_days", tuesday, range("2026-07-16", "2026-10-13")],
        ["last_12_months", tuesday, range("2025-11-01", "2026-10-31")],
        ["last_month", january, range("2025-12-01", "2025-12-31")],
        ["this_quarter", january, range("2026-01-01", "2026-03-31")],
        ["last_quarter", january, range("2025-10-01", "2025-12-31")],
        ["last_12_months", january, range("2025-02-01", "2026-01-31")],
    ] as const)("%s on %s is %j", (preset, today, expected) => {
        expect(presetRange(preset, today)).toEqual(expected);
    });

    it("has a label for every preset", () => {
        for (const label of Object.values(PERIOD_PRESETS)) expect(label).toMatch(/\S/);
    });

    it("gives a forward range for every preset on every day of 2025-2028", () => {
        const problems: string[] = [];
        for (let date = new Date(2025, 0, 1); date.getFullYear() <= 2028; date = addDays(date, 1)) {
            for (const preset of Object.keys(PERIOD_PRESETS) as PeriodPreset[]) {
                const result = presetRange(preset, date);
                if (result.from > result.to) problems.push(`${preset} on ${iso(date)}: ${JSON.stringify(result)}`);
            }
            const last30 = presetRange("last_30_days", date);
            if (rangeDays(last30) !== 30 || last30.to !== iso(date)) problems.push(`last_30_days on ${iso(date)}`);
        }
        expect(problems).toEqual([]);
    });
});

describe("describeRange", () => {
    it.each([
        [range("2026-10-01", "2026-10-31"), "Oct 2026"],
        [range("2026-01-01", "2026-12-31"), "2026"],
        [range("2026-01-01", "2026-03-31"), "Jan – Mar 2026"],
        [range("2025-11-01", "2026-02-28"), "Nov 2025 – Feb 2026"],
        [range("2025-01-01", "2026-12-31"), "Jan 2025 – Dec 2026"],
        [range("2026-10-01", "2026-10-13"), "1 Oct – 13 Oct 2026"],
        [range("2025-12-20", "2026-01-05"), "20 Dec 2025 – 5 Jan 2026"],
        [range("2026-10-13", "2026-10-13"), "13 Oct 2026"],
    ])("describes %j as %s", (value, text) => {
        expect(describeRange(value)).toBe(text);
    });
});

// Randomised checks of the rules the reports rely on, over many generated ranges
describe("period properties", () => {
    const random = createRandom();
    const randomRange = (): DateRange => {
        const start = new Date(random.int(1990, 2060), random.int(0, 11), random.int(1, 31));
        const end = random.bool(0.3)
            // whole calendar months
            ? new Date(start.getFullYear(), start.getMonth() + random.int(1, 36), 0)
            : addDays(start, random.int(0, 800));
        const from = random.bool(0.3) ? new Date(start.getFullYear(), start.getMonth(), 1) : start;
        return { from: iso(from), to: iso(end < from ? from : end) };
    };
    const cases = Array.from({ length: 3000 }, randomRange);

    it(`previousPeriod ends the day before the period starts and never overlaps it (seed ${random.seed})`, () => {
        const problems = cases.filter((current) => {
            const previous = previousPeriod(current);
            return previous.from > previous.to || iso(addDays(day(previous.to), 1)) !== current.from;
        });
        expect(problems).toEqual([]);
    });

    it(`previousPeriod keeps the length: whole months stay whole months, anything else the same days (seed ${random.seed})`, () => {
        const problems = cases.filter((current) => {
            const previous = previousPeriod(current);
            const wholeMonths = current.from.endsWith("-01") && iso(addDays(day(current.to), 1)).endsWith("-01");
            if (!wholeMonths) return rangeDays(previous) !== rangeDays(current);
            const months = (r: DateRange) => {
                const a = day(r.from);
                const b = day(r.to);
                return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
            };
            return !previous.from.endsWith("-01") || !iso(addDays(day(previous.to), 1)).endsWith("-01") || months(previous) !== months(current);
        });
        expect(problems).toEqual([]);
    });

    it(`samePeriodBefore gives a forward range strictly earlier than the period (seed ${random.seed})`, () => {
        const problems: string[] = [];
        for (const current of cases) {
            for (const unit of ["day", "week", "month", "year"] as const) {
                const before = samePeriodBefore(current, unit);
                if (before.from > before.to || before.from >= current.from || before.to >= current.to) {
                    problems.push(`${unit} ${JSON.stringify(current)} -> ${JSON.stringify(before)}`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    it(`describeRange always names the end year (seed ${random.seed})`, () => {
        const problems = cases.filter((current) => !describeRange(current).includes(current.to.slice(0, 4)));
        expect(problems).toEqual([]);
    });
});
