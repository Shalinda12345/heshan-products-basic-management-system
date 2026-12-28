import { describe, expect, it } from "vitest";
import { RequestError } from "@/app/lib/api-error";
import {
    AMOUNT_LIMIT, dateParam, dateRangeParams, intParam, isoDate, likeContains, optionalAmount, optionalBoolean,
    optionalText, pageParams, periodParams, positiveId, positiveNumber, reportRangeParams, requiredText, statusParam,
    yearMonthParams,
} from "@/app/lib/validation";

const query = (text: string) => new URLSearchParams(text);

// Runs `fn` and returns the RequestError it throws (failing the test if it throws anything else or nothing)
function requestError(fn: () => unknown): RequestError {
    try {
        fn();
    } catch (error) {
        expect(error).toBeInstanceOf(RequestError);
        return error as RequestError;
    }
    throw new Error("expected a RequestError, but nothing was thrown");
}

describe("requiredText", () => {
    it("trims the text", () => {
        expect(requiredText("  Kamal Stores  ", "Name")).toBe("Kamal Stores");
    });

    it("accepts a number as text", () => {
        expect(requiredText(123, "Name")).toBe("123");
    });

    it.each(["", "   ", "\t\n", null, undefined, true, {}, []])("requires a value, not %j", (value) => {
        const error = requestError(() => requiredText(value, "Customer name"));
        expect(error.message).toBe("Customer name is required.");
        expect(error.status).toBe(400);
    });

    it("allows exactly the maximum length after trimming", () => {
        expect(requiredText(` ${"a".repeat(255)} `, "Name")).toHaveLength(255);
        expect(requiredText("abcde", "Code", 5)).toBe("abcde");
    });

    it("rejects one character over the maximum", () => {
        expect(requestError(() => requiredText("a".repeat(256), "Name")).message).toBe("Name must be at most 255 characters.");
        expect(requestError(() => requiredText("abcdef", "Code", 5)).message).toBe("Code must be at most 5 characters.");
    });
});

describe("optionalText", () => {
    it.each([undefined, null, "", "   "])("treats %j as not given", (value) => {
        expect(optionalText(value, "Phone")).toBeNull();
    });

    it("trims the text and accepts numbers", () => {
        expect(optionalText("  0771234567 ", "Phone")).toBe("0771234567");
        expect(optionalText(42, "Phone")).toBe("42");
    });

    it("enforces the maximum length", () => {
        expect(optionalText("x".repeat(50), "Phone", 50)).toHaveLength(50);
        expect(requestError(() => optionalText("x".repeat(51), "Phone", 50)).message).toBe("Phone must be at most 50 characters.");
    });

    // Objects, arrays and booleans are turned into text ("[object Object]", "077,123", "true") and saved as-is
    it.fails("KNOWN DEFECT: rejects values that are not text or numbers", () => {
        expect(() => optionalText({}, "Phone")).toThrow(RequestError);
        expect(() => optionalText(["077", "123"], "Phone")).toThrow(RequestError);
        expect(() => optionalText(true, "Phone")).toThrow(RequestError);
    });
});

describe("optionalAmount", () => {
    it.each([undefined, null, ""])("treats %j as blank", (value) => {
        expect(optionalAmount(value, "Price")).toBeNull();
    });

    it.each([
        [0, 0],
        ["0", 0],
        [12.5, 12.5],
        ["12.345", 12.35],
        [12.344, 12.34],
        [AMOUNT_LIMIT - 0.01, 99_999_999.99],
    ])("rounds %j to the cent: %s", (value, expected) => {
        expect(optionalAmount(value, "Price")).toBe(expected);
    });

    it.each([-0.01, -1, "abc", "Infinity", NaN, Infinity, {}])("rejects %j", (value) => {
        expect(requestError(() => optionalAmount(value, "Price")).message).toBe("Price must be a number of 0 or more.");
    });

    it.each([AMOUNT_LIMIT, 1e9, "1e8"])("rejects %j as too large for the column", (value) => {
        expect(requestError(() => optionalAmount(value, "Price")).message).toBe("Price is too large.");
    });
});

describe("positiveNumber", () => {
    it.each([[0.01, 0.01], [1, 1], ["3", 3], ["2.5", 2.5], [AMOUNT_LIMIT - 1, AMOUNT_LIMIT - 1]])("accepts %j", (value, expected) => {
        expect(positiveNumber(value, "Quantity")).toBe(expected);
    });

    it.each([0, -1, "0", "", null, undefined, "abc", NaN, Infinity, -Infinity, "Infinity"])("rejects %j", (value) => {
        expect(requestError(() => positiveNumber(value, "Quantity")).message).toBe("Quantity must be greater than 0.");
    });

    it("rejects amounts too large for the column", () => {
        expect(requestError(() => positiveNumber(AMOUNT_LIMIT, "Quantity")).message).toBe("Quantity is too large.");
    });
});

describe("optionalBoolean", () => {
    it("passes booleans through and treats a missing value as not given", () => {
        expect(optionalBoolean(true, "Active")).toBe(true);
        expect(optionalBoolean(false, "Active")).toBe(false);
        expect(optionalBoolean(undefined, "Active")).toBeUndefined();
    });

    it.each([null, "true", "false", 1, 0, ""])("rejects %j", (value) => {
        expect(requestError(() => optionalBoolean(value, "Active")).message).toBe("Active must be true or false.");
    });
});

describe("isoDate", () => {
    it("returns a valid date unchanged", () => {
        expect(isoDate("2028-02-29", "Sale date")).toBe("2028-02-29");
    });

    it.each(["2026-02-29", "2026-13-01", "13/10/2026", "", null, 20261013])("rejects %j", (value) => {
        expect(requestError(() => isoDate(value, "Sale date")).message).toBe("Sale date must be a valid date (YYYY-MM-DD).");
    });
});

describe("positiveId", () => {
    it.each([[1, 1], ["7", 7], [" 7 ", 7], ["1e3", 1000], [2_147_483_647, 2_147_483_647]])("accepts %j as %s", (value, id) => {
        expect(positiveId(value)).toBe(id);
    });

    it.each(["0", 0, "-1", "1.5", "abc", "", null, undefined, NaN, {}])("rejects %j", (value) => {
        const error = requestError(() => positiveId(value, "product"));
        expect(error.message).toBe("Invalid product.");
        expect(error.status).toBe(400);
    });

    it("names an id by default", () => {
        expect(requestError(() => positiveId("x")).message).toBe("Invalid id.");
    });

    // Number(true) is 1 and Number([5]) is 5, so a boolean or a one-element array passes as an id
    it.fails("KNOWN DEFECT: rejects booleans and arrays", () => {
        expect(() => positiveId(true)).toThrow(RequestError);
        expect(() => positiveId([5])).toThrow(RequestError);
    });
});

describe("intParam and yearMonthParams", () => {
    it("reads a whole number within the bounds", () => {
        expect(intParam(query("n=1"), "n", 1, 12)).toBe(1);
        expect(intParam(query("n=12"), "n", 1, 12)).toBe(12);
        expect(intParam(query("n=%207%20"), "n", 1, 12)).toBe(7);
    });

    it("treats a missing or empty parameter as not given", () => {
        expect(intParam(query(""), "n", 1, 12)).toBeNull();
        expect(intParam(query("n="), "n", 1, 12)).toBeNull();
    });

    it.each(["0", "13", "1.5", "abc", "-1"])("rejects n=%s", (value) => {
        expect(requestError(() => intParam(query(`n=${value}`), "n", 1, 12)).message).toBe(
            "Invalid parameter: n must be a whole number from 1 to 12"
        );
    });

    it("bounds the year to 1900-2999 and the month to 1-12", () => {
        expect(yearMonthParams(query("year=1900&month=1"))).toEqual({ year: 1900, month: 1 });
        expect(yearMonthParams(query("year=2999&month=12"))).toEqual({ year: 2999, month: 12 });
        expect(yearMonthParams(query(""))).toEqual({ year: null, month: null });
        expect(() => yearMonthParams(query("year=1899"))).toThrow(RequestError);
        expect(() => yearMonthParams(query("year=3000"))).toThrow(RequestError);
        expect(() => yearMonthParams(query("month=0"))).toThrow(RequestError);
        expect(() => yearMonthParams(query("month=13"))).toThrow(RequestError);
    });
});

describe("dateParam and dateRangeParams", () => {
    it("reads dates and treats empty ones as not given", () => {
        expect(dateParam(query("from=2026-10-01"), "from")).toBe("2026-10-01");
        expect(dateParam(query("from="), "from")).toBeNull();
        expect(dateParam(query(""), "from")).toBeNull();
    });

    it("rejects an invalid date, naming the parameter", () => {
        expect(requestError(() => dateParam(query("to=2026-02-30"), "to")).message).toBe("Invalid parameter: to must be a YYYY-MM-DD date");
    });

    it("accepts an open-ended or same-day range", () => {
        expect(dateRangeParams(query("from=2026-10-01"))).toEqual({ from: "2026-10-01", to: null });
        expect(dateRangeParams(query("to=2026-10-01"))).toEqual({ from: null, to: "2026-10-01" });
        expect(dateRangeParams(query("from=2026-10-13&to=2026-10-13"))).toEqual({ from: "2026-10-13", to: "2026-10-13" });
    });

    it("rejects a range the wrong way round", () => {
        expect(requestError(() => dateRangeParams(query("from=2026-10-14&to=2026-10-13"))).message).toBe(
            "Invalid parameters: from must not be after to"
        );
    });

    it("can require both ends", () => {
        expect(() => dateRangeParams(query("from=2026-10-01"), true)).toThrow("from and to (YYYY-MM-DD) are required");
        expect(() => dateRangeParams(query(""), true)).toThrow(RequestError);
        expect(dateRangeParams(query("from=2026-10-01&to=2026-10-31"), true)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    });
});

describe("reportRangeParams", () => {
    it("accepts a period of up to 3660 days", () => {
        // 2016-01-01 .. 2026-01-07 is exactly 3660 days, counting both ends (2016, 2020 and 2024 are leap years)
        expect(reportRangeParams(query("from=2016-01-01&to=2026-01-07"))).toEqual({ from: "2016-01-01", to: "2026-01-07" });
    });

    it("rejects one day more", () => {
        expect(requestError(() => reportRangeParams(query("from=2016-01-01&to=2026-01-08"))).message).toBe(
            "Invalid parameters: the period can be at most 10 years"
        );
    });

    it("requires both ends", () => {
        expect(() => reportRangeParams(query("from=2026-10-01"))).toThrow(RequestError);
    });
});

describe("periodParams", () => {
    const now = new Date(2026, 9, 13, 10, 30);

    it("defaults to today, this week or this month", () => {
        expect(periodParams(query(""), "day", now)).toEqual({ start: new Date(2026, 9, 13), end: new Date(2026, 9, 13, 23, 59, 59, 999) });
        expect(periodParams(query(""), "week", now)).toEqual({ start: new Date(2026, 9, 12), end: new Date(2026, 9, 18, 23, 59, 59, 999) });
        expect(periodParams(query(""), "month", now)).toEqual({ start: new Date(2026, 9, 1), end: new Date(2026, 9, 31, 23, 59, 59, 999) });
    });

    it("lists the month in ?year=&month= whatever the default", () => {
        const february = { start: new Date(2028, 1, 1), end: new Date(2028, 1, 29, 23, 59, 59, 999) };
        expect(periodParams(query("year=2028&month=2"), "day", now)).toEqual(february);
        expect(periodParams(query("year=2028&month=2"), "week", now)).toEqual(february);
        expect(periodParams(query("year=2028&month=2"), "month", now)).toEqual(february);
    });

    it("fills in the other half for a month listing", () => {
        expect(periodParams(query("month=2"), "month", now).start).toEqual(new Date(2026, 1, 1));
        expect(periodParams(query("year=2025"), "month", now).start).toEqual(new Date(2025, 9, 1));
    });

    it("ignores a lone year or month for a day or week listing", () => {
        expect(periodParams(query("year=2025"), "day", now).start).toEqual(new Date(2026, 9, 13));
        expect(periodParams(query("month=2"), "week", now).start).toEqual(new Date(2026, 9, 12));
    });

    it("rejects an invalid month", () => {
        expect(() => periodParams(query("year=2026&month=13"), "month", now)).toThrow(RequestError);
    });
});

describe("pageParams", () => {
    it("defaults to the first page", () => {
        expect(pageParams(query(""))).toEqual({ page: 1, pageSize: 50 });
        expect(pageParams(query(""), 20, 100)).toEqual({ page: 1, pageSize: 20 });
    });

    it("accepts the bounds", () => {
        expect(pageParams(query("page=3&page_size=1"))).toEqual({ page: 3, pageSize: 1 });
        expect(pageParams(query("page_size=200"))).toEqual({ page: 1, pageSize: 200 });
    });

    it.each(["0", "-1", "1.5", "abc", ""])("rejects page=%s", (value) => {
        expect(requestError(() => pageParams(query(`page=${value}`))).message).toBe("Invalid parameter: page must be a positive integer");
    });

    it.each(["0", "201", "abc", "2.5", ""])("rejects page_size=%s", (value) => {
        expect(requestError(() => pageParams(query(`page_size=${value}`))).message).toBe("Invalid parameter: page_size must be between 1 and 200");
    });

    it("uses the given maximum page size", () => {
        expect(() => pageParams(query("page_size=101"), 20, 100)).toThrow("page_size must be between 1 and 100");
    });
});

describe("statusParam", () => {
    it.each([["", null], ["all", null], ["posted", "posted"], ["void", "void"]])("reads status=%s", (value, expected) => {
        expect(statusParam(query(`status=${value}`))).toBe(expected);
    });

    it("treats a missing status as all", () => {
        expect(statusParam(query(""))).toBeNull();
    });

    it.each(["POSTED", "voided", "draft"])("rejects status=%s", (value) => {
        expect(() => statusParam(query(`status=${value}`))).toThrow('status must be "posted", "void" or "all"');
    });
});

describe("likeContains", () => {
    it("wraps the text in wildcards", () => {
        expect(likeContains("Kamal")).toBe("%Kamal%");
        expect(likeContains("")).toBe("%%");
    });

    it("takes % _ and \\ literally", () => {
        expect(likeContains("50%_off\\")).toBe("%50\\%\\_off\\\\%");
    });
});
