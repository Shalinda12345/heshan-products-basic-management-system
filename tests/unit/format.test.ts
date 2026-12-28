import { describe, expect, it } from "vitest";
import {
    MONTH_ABBR, MONTH_NAMES, formatAmount, formatChange, formatCompact, formatDate, formatDateTime, formatMoney,
    formatMoneyChange, formatPercent, formatQty, percentChange, percentChangeOfPositive,
} from "@/app/lib/format";

// U+2212, the minus sign the app uses in money and percentages
const MINUS = "−";

describe("formatMoney", () => {
    it.each([
        [1234.5, "Rs. 1,234.50"],
        [0, "Rs. 0.00"],
        [0.005, "Rs. 0.01"],
        [99_999_999.99, "Rs. 99,999,999.99"],
        [-5, `${MINUS}Rs. 5.00`],
        [-1234.567, `${MINUS}Rs. 1,234.57`],
        [null, "Rs. 0.00"],
        [undefined, "Rs. 0.00"],
    ])("formats %s as %s", (value, text) => {
        expect(formatMoney(value)).toBe(text);
    });

    // formatPercent deliberately drops the sign of a value that rounds to zero; formatMoney does not, so a
    // floating-point remainder such as -0.004 is shown as a negative zero amount
    it.fails("KNOWN DEFECT: shows no minus sign on an amount that rounds to zero", () => {
        expect(formatMoney(-0.004)).toBe("Rs. 0.00");
    });
});

describe("formatAmount", () => {
    it("formats without the currency and keeps the sign", () => {
        expect(formatAmount(1234.5)).toBe("1,234.50");
        expect(formatAmount(-2)).toBe("-2.00");
        expect(formatAmount(null)).toBe("0.00");
    });
});

describe("formatQty", () => {
    it.each([
        [12, "12"],
        [12.5, "12.5"],
        [12.345, "12.35"],
        [12.3449, "12.34"],
        [1_000_000, "1,000,000"],
        [null, "0"],
    ])("formats %s as %s", (value, text) => {
        expect(formatQty(value)).toBe(text);
    });
});

describe("formatCompact", () => {
    it.each([
        [999, "999"],
        [1234, "1.2K"],
        [45_300, "45.3K"],
        [1_234_567, "1.2M"],
        [2_500_000_000, "2.5B"],
        [undefined, "0"],
    ])("formats %s as %s", (value, text) => {
        expect(formatCompact(value)).toBe(text);
    });
});

describe("formatChange", () => {
    it.each([
        [12.34, "+12.3%"],
        [1.26, "+1.3%"],
        [-1.26, `${MINUS}1.3%`],
        [-4, `${MINUS}4.0%`],
        [0, "0.0%"],
        [0.04, "0.0%"],
        [-0.04, "0.0%"],
        [null, "—"],
        [undefined, "—"],
        [Infinity, "—"],
        [NaN, "—"],
    ])("formats %s as %s", (value, text) => {
        expect(formatChange(value)).toBe(text);
    });
});

describe("formatPercent", () => {
    it.each([
        [12.345, 1, "12.3%"],
        [12.345, 0, "12%"],
        [40, 2, "40.00%"],
        [-12.5, 1, `${MINUS}12.5%`],
        [-0.05, 1, `${MINUS}0.1%`],
        // Rounds to zero: no minus sign on "0.0%"
        [-0.04, 1, "0.0%"],
        [0, 1, "0.0%"],
        [null, 1, "—"],
        [-Infinity, 1, "—"],
    ])("formats %s with %s digits as %s", (value, digits, text) => {
        expect(formatPercent(value, digits)).toBe(text);
    });

    it("uses one digit by default", () => {
        expect(formatPercent(33.333)).toBe("33.3%");
    });
});

describe("percentChange", () => {
    it.each([
        [150, 100, 50],
        [50, 100, -50],
        [0, 100, -100],
        [100, 100, 0],
        // Against a negative base the direction still follows the change: -50 → 50 is up 200%
        [50, -50, 200],
        [-100, -50, -100],
    ])("%s against a previous %s is a change of %s%", (current, previous, expected) => {
        expect(percentChange(current, previous)).toBeCloseTo(expected, 10);
    });

    it("has nothing to compare with when the previous value is 0", () => {
        expect(percentChange(100, 0)).toBeNull();
        expect(percentChange(0, 0)).toBeNull();
    });
});

describe("percentChangeOfPositive", () => {
    it("compares two positive values", () => {
        expect(percentChangeOfPositive(150, 100)).toBe(50);
        expect(percentChangeOfPositive(0, 100)).toBe(-100);
    });

    it("gives no percentage when either value is a loss or the base is zero", () => {
        expect(percentChangeOfPositive(-10, 100)).toBeNull();
        expect(percentChangeOfPositive(100, -10)).toBeNull();
        expect(percentChangeOfPositive(100, 0)).toBeNull();
    });
});

describe("formatMoneyChange", () => {
    it.each([
        [2320, "+Rs. 2,320.00"],
        [-2320, `${MINUS}Rs. 2,320.00`],
        [0, "Rs. 0.00"],
    ])("formats %s as %s", (value, text) => {
        expect(formatMoneyChange(value)).toBe(text);
    });
});

describe("formatDate and formatDateTime", () => {
    it("reads a bare date as that business day, not UTC", () => {
        expect(formatDate("2026-10-13")).toBe("13 Oct 2026");
        expect(formatDate("2026-01-01")).toBe("1 Jan 2026");
    });

    it("shows a UTC timestamp in local time", () => {
        // 18:30 UTC is 00:00 the next day in Colombo (UTC+5:30)
        expect(formatDate("2026-10-13T18:30:00Z")).toBe("14 Oct 2026");
        expect(formatDateTime("2026-10-13T08:35:00Z")).toBe("13 Oct 2026, 14:05");
    });

    it("reads a database DATETIME string as local time", () => {
        expect(formatDate("2026-10-13 14:05:00")).toBe("13 Oct 2026");
        expect(formatDateTime("2026-10-13 14:05:00")).toBe("13 Oct 2026, 14:05");
    });

    it("pads hours and minutes", () => {
        expect(formatDateTime(new Date(2026, 9, 13, 7, 5))).toBe("13 Oct 2026, 07:05");
    });

    it("accepts Date objects", () => {
        expect(formatDate(new Date(2026, 11, 31))).toBe("31 Dec 2026");
    });

    it.each([null, undefined, "", "garbage"])("shows a dash for %j", (value) => {
        expect(formatDate(value)).toBe("—");
        expect(formatDateTime(value)).toBe("—");
    });

    it("shows a dash for an invalid Date", () => {
        expect(formatDate(new Date(NaN))).toBe("—");
        expect(formatDateTime(new Date(NaN))).toBe("—");
    });
});

describe("month names", () => {
    it("spells out all twelve months", () => {
        expect(MONTH_ABBR).toHaveLength(12);
        expect(MONTH_NAMES).toHaveLength(12);
        MONTH_ABBR.forEach((abbr, i) => expect(MONTH_NAMES[i].startsWith(abbr)).toBe(true));
        expect(MONTH_ABBR[8]).toBe("Sep");
    });
});
