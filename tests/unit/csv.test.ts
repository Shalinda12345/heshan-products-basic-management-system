import { describe, expect, it } from "vitest";
import { toCsv } from "@/app/lib/csv";

const csv = (values: (string | number | null)[]) =>
    toCsv(values.map((v) => ({ v })), [{ header: "Value", value: (row) => row.v }]).replace(/^\uFEFF/, "").trim().split("\r\n").slice(1);

describe("toCsv", () => {
    it("defuses text that a spreadsheet would run as a formula", () => {
        expect(csv(["=SUM(A1)", "+1", "-cmd", "@x"])).toEqual(['"\'=SUM(A1)"', '"\'+1"', '"\'-cmd"', '"\'@x"']);
    });

    it("keeps negative amounts as numbers", () => {
        expect(csv(["-2120.00", -5, "-0.5"])).toEqual(['"-2120.00"', '"-5"', '"-0.5"']);
    });

    it("quotes every cell and doubles quotes inside it", () => {
        expect(csv(['He said "hi"', null])).toEqual(['"He said ""hi"""', '""']);
    });

    it("writes an empty cell for a missing value", () => {
        const text = toCsv([{ v: undefined }], [{ header: "Value", value: (row: { v: undefined }) => row.v }]);
        expect(text).toBe('﻿"Value"\r\n""\r\n');
    });

    it("keeps signed whole numbers written as text", () => {
        expect(csv(["-5", "-2120"])).toEqual(['"-5"', '"-2120"']);
    });

    it("defuses text that only starts like a number", () => {
        expect(csv(["-1+1", "-5abc", "+5", "-2.5.1", "-"])).toEqual(['"\'-1+1"', '"\'-5abc"', '"\'+5"', '"\'-2.5.1"', '"\'-"']);
    });

    it("defuses tab and carriage-return prefixes", () => {
        expect(csv(["\t=1+1", "\r=1+1"])).toEqual(['"\'\t=1+1"', '"\'\r=1+1"']);
    });

    it("leaves = + - @ alone in the middle of text", () => {
        expect(csv(["a=b", "kamal@example.com", "Rs. 5-10", "1+1"])).toEqual(['"a=b"', '"kamal@example.com"', '"Rs. 5-10"', '"1+1"']);
    });

    it("writes a header line, then one line per row, separated by commas", () => {
        const rows = [{ name: "Yogurt", qty: 5 }, { name: "Curd, 1L", qty: 2 }];
        const text = toCsv(rows, [{ header: "Product", value: (r) => r.name }, { header: "Qty", value: (r) => r.qty }]);
        expect(text).toBe('﻿"Product","Qty"\r\n"Yogurt","5"\r\n"Curd, 1L","2"\r\n');
    });
});
