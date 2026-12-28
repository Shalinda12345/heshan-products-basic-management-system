// Property-based tests: rules that must hold for every input, checked against thousands of generated inputs.
// Inputs come from a seeded generator (tests/helpers/random.ts): set TEST_SEED to explore other inputs.
import { describe, expect, it } from "vitest";
import { toCsv } from "@/app/lib/csv";
import { roundMoney } from "@/app/lib/money";
import { AMOUNT_LIMIT } from "@/app/lib/validation";
import { createRandom } from "../helpers/random";

const RUNS = 5000;

describe("roundMoney properties", () => {
    const random = createRandom();
    // Amounts with up to 6 decimals, across the range the DOUBLE(10,2) columns hold
    const amounts = Array.from({ length: RUNS }, () => {
        const magnitude = random.pick([1, 100, 10_000, 1_000_000, 99_999_999]);
        const value = Math.round(random.next() * magnitude * 1e6) / 1e6;
        return random.bool(0.2) ? -value : value;
    });

    it(`is idempotent (seed ${random.seed})`, () => {
        expect(amounts.filter((x) => roundMoney(roundMoney(x)) !== roundMoney(x))).toEqual([]);
    });

    it(`moves a value by at most half a cent (seed ${random.seed})`, () => {
        expect(amounts.filter((x) => Math.abs(roundMoney(x) - x) > 0.005 + 1e-7)).toEqual([]);
    });

    it(`leaves whole cents unchanged (seed ${random.seed})`, () => {
        const cents = Array.from({ length: RUNS }, () => random.int(-9_999_999_999, 9_999_999_999));
        expect(cents.filter((c) => roundMoney(c / 100) !== c / 100)).toEqual([]);
    });

    it(`gives at most two decimals for quantity × price (seed ${random.seed})`, () => {
        const problems: string[] = [];
        let checked = 0;
        while (checked < RUNS) {
            const quantity = random.int(1, 10_000) / random.pick([1, 2, 4, 10, 100]);
            const price = random.int(1, 10_000_000) / 100;
            // Totals from AMOUNT_LIMIT up are rejected before they are stored
            if (quantity * price >= AMOUNT_LIMIT) continue;
            checked++;
            const total = roundMoney(quantity * price);
            if (Math.abs(total * 100 - Math.round(total * 100)) > 1e-6) problems.push(`${quantity} × ${price} = ${total}`);
        }
        expect(problems).toEqual([]);
    });

    // Math.round rounds halves towards +∞, so a negative half-cent rounds towards zero: -0.125 → -0.12 but 0.125 → 0.13.
    // Only matters for negative amounts (e.g. a stock count difference); recorded here so a change is deliberate.
    it("rounds exact half cents towards +∞", () => {
        expect(roundMoney(0.125)).toBe(0.13);
        expect(roundMoney(-0.125)).toBe(-0.12);
    });
});

// A small RFC 4180 parser, independent of app/lib/csv, to read the files back
function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
            if (c === '"') { quoted = false; i++; continue; }
            cell += c; i++; continue;
        }
        if (c === '"') { quoted = true; i++; continue; }
        if (c === ",") { row.push(cell); cell = ""; i++; continue; }
        if (c === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i += 2; continue; }
        cell += c; i++;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

describe("toCsv properties", () => {
    const random = createRandom();
    const alphabet = ["a", "Z", "7", " ", ",", '"', "'", "\r", "\n", "\r\n", "\t", "=", "+", "-", "@", ".", "é", "ශ්‍රී", "😀", "Rs."];
    const randomText = () => Array.from({ length: random.int(0, 12) }, () => random.pick(alphabet)).join("");
    const randomValue = (): string | number | null | undefined => {
        const kind = random.int(0, 9);
        if (kind === 0) return null;
        if (kind === 1) return undefined;
        if (kind <= 3) return random.int(-1_000_000, 1_000_000) / random.pick([1, 100]);
        if (kind === 4) return `-${random.int(0, 99_999)}.${String(random.int(0, 99)).padStart(2, "0")}`;
        return randomText();
    };
    const DANGEROUS = /^[=+\-@\t\r]/;
    const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

    type Row = { a: string | number | null | undefined; b: string | number | null | undefined; c: string | number | null | undefined };
    const columns = (["a", "b", "c"] as const).map((key) => ({ header: key, value: (row: Row) => row[key] }));
    const tables = Array.from({ length: 300 }, () => Array.from({ length: random.int(0, 8) }, (): Row => ({ a: randomValue(), b: randomValue(), c: randomValue() })));

    it(`writes a BOM, CRLF line endings and one line per row (seed ${random.seed})`, () => {
        for (const rows of tables) {
            const text = toCsv(rows, columns);
            expect(text.startsWith("﻿")).toBe(true);
            expect(text.endsWith("\r\n")).toBe(true);
            expect(parseCsv(text.slice(1))).toHaveLength(rows.length + 1);
        }
    });

    it(`reads back every value, with only formula-like text prefixed by an apostrophe (seed ${random.seed})`, () => {
        const problems: string[] = [];
        for (const rows of tables) {
            const parsed = parseCsv(toCsv(rows, columns).slice(1));
            expect(parsed[0]).toEqual(["a", "b", "c"]);
            rows.forEach((row, r) => {
                (["a", "b", "c"] as const).forEach((key, k) => {
                    const value = row[key];
                    const text = value === null || value === undefined ? "" : String(value);
                    const defused = typeof value === "string" && DANGEROUS.test(text) && !PLAIN_NUMBER.test(text);
                    const expected = defused ? `'${text}` : text;
                    if (parsed[r + 1][k] !== expected) problems.push(`${JSON.stringify(value)} -> ${JSON.stringify(parsed[r + 1][k])}`);
                });
            });
        }
        expect(problems).toEqual([]);
    });

    it(`never lets a text cell start a formula (seed ${random.seed})`, () => {
        const problems: string[] = [];
        for (const rows of tables) {
            const parsed = parseCsv(toCsv(rows, columns).slice(1));
            rows.forEach((row, r) => (["a", "b", "c"] as const).forEach((key, k) => {
                const cell = parsed[r + 1][k];
                if (typeof row[key] === "string" && DANGEROUS.test(cell) && !PLAIN_NUMBER.test(cell)) problems.push(cell);
            }));
        }
        expect(problems).toEqual([]);
    });
});
