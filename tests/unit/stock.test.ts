// The stock vocabulary pinned exactly (vocabulary.test.ts checks its rules; a rule that loops over a list passes
// when the list is empty, so the lists themselves are pinned here). Found by mutation testing (stryker.config.mjs).
import { describe, expect, it } from "vitest";
import { LOW_STOCK_THRESHOLD, MANUAL_MOVEMENT_TYPES, MOVEMENT_TYPES, lowStockLevel, stockStatus } from "@/app/lib/stock";

describe("stock movement vocabulary", () => {
    it("offers exactly these reasons for recording stock by hand", () => {
        expect(MANUAL_MOVEMENT_TYPES).toEqual({
            IN: ["production", "adjustment_in"],
            OUT: ["damaged", "internal_use", "adjustment_out"],
        });
    });

    it("moves each type of movement in its own direction", () => {
        expect(Object.fromEntries(Object.entries(MOVEMENT_TYPES).map(([type, { direction }]) => [type, direction]))).toEqual({
            production: "IN", adjustment_in: "IN", sale_return: "IN", opening_balance: "IN", sale_void: "IN", write_off_reversal: "IN",
            sale: "OUT", damaged: "OUT", internal_use: "OUT", adjustment_out: "OUT", write_off: "OUT", sale_return_reversal: "OUT",
        });
    });

    it("classifies every movement type as manual or recorded by its own screen", () => {
        const automatic = ["sale", "sale_void", "sale_return", "sale_return_reversal", "write_off", "write_off_reversal", "opening_balance"];
        const manual = [...MANUAL_MOVEMENT_TYPES.IN, ...MANUAL_MOVEMENT_TYPES.OUT];
        expect([...manual, ...automatic].sort()).toEqual(Object.keys(MOVEMENT_TYPES).sort());
    });

    it("gives every type a label", () => {
        for (const [type, { label }] of Object.entries(MOVEMENT_TYPES)) expect(label, type).toMatch(/\S/);
    });
});

describe("low-stock rules at their edges", () => {
    it("flags low stock below the default threshold of 10", () => {
        expect(LOW_STOCK_THRESHOLD).toBe(10);
        expect([9.99, 10, 10.01].map((q) => stockStatus(q))).toEqual(["low", "ok", "ok"]);
    });

    it("flags low stock at or below a product's own reorder level, including a level of 0", () => {
        expect([0, 0.01, 25, 25.01].map((q) => stockStatus(q, 25))).toEqual(["out", "low", "low", "ok"]);
        expect([0, 0.01].map((q) => stockStatus(q, 0))).toEqual(["out", "ok"]);
        expect(lowStockLevel(0)).toBe(0);
    });

    it("treats any negative stock as out", () => {
        for (const reorder of [null, undefined, -1, 0, 5]) expect(stockStatus(-0.01, reorder), String(reorder)).toBe("out");
    });
});
