import { describe, expect, it } from "vitest";
import { EXPENSE_KINDS, isExpenseKind } from "@/app/lib/expense-kinds";
import { RETURN_TYPES, isReturnType, returnTypeLabel } from "@/app/lib/returns";
import { LOW_STOCK_THRESHOLD, MANUAL_MOVEMENT_TYPES, MOVEMENT_TYPES, lowStockLevel, movementLabel, stockStatus } from "@/app/lib/stock";

// Keys every plain object inherits: lookups by user-supplied names must not mistake them for real entries
const INHERITED = ["toString", "constructor", "hasOwnProperty", "__proto__", "valueOf"];

describe("stock movement types", () => {
    it("lets users pick only movements in the matching direction", () => {
        for (const direction of ["IN", "OUT"] as const) {
            for (const type of MANUAL_MOVEMENT_TYPES[direction]) expect(MOVEMENT_TYPES[type].direction).toBe(direction);
        }
    });

    it("keeps automatic movements (sales, returns, voids) off the manual list", () => {
        const manual = [...MANUAL_MOVEMENT_TYPES.IN, ...MANUAL_MOVEMENT_TYPES.OUT];
        for (const automatic of ["sale", "sale_void", "sale_return", "sale_return_reversal", "write_off", "write_off_reversal", "opening_balance"]) {
            expect(manual).not.toContain(automatic);
        }
    });

    it("pairs every automatic movement with its reversal in the opposite direction", () => {
        const pairs = [["sale", "sale_void"], ["sale_return", "sale_return_reversal"], ["write_off", "write_off_reversal"]] as const;
        for (const [movement, reversal] of pairs) expect(MOVEMENT_TYPES[movement].direction).not.toBe(MOVEMENT_TYPES[reversal].direction);
    });

    it("labels known movements and passes unknown names through", () => {
        expect(movementLabel("sale")).toBe("Sale");
        expect(movementLabel("adjustment_out")).toBe("Count Correction (−)");
        expect(movementLabel("mystery")).toBe("mystery");
        for (const key of INHERITED) expect(movementLabel(key)).toBe(key);
    });

    it("has a distinct label for every movement", () => {
        const labels = Object.values(MOVEMENT_TYPES).map((type) => type.label);
        expect(new Set(labels).size).toBe(labels.length);
    });
});

describe("stockStatus and lowStockLevel", () => {
    it.each([
        [0, undefined, "out"],
        [-1, undefined, "out"],
        [0.5, undefined, "low"],
        [LOW_STOCK_THRESHOLD - 0.01, undefined, "low"],
        [LOW_STOCK_THRESHOLD, undefined, "ok"],
        [500, null, "ok"],
        // A product's own reorder level: at or below it is low
        [5, 5, "low"],
        [5.01, 5, "ok"],
        [25, 30, "low"],
        [1, 0, "ok"],
        [0, 0, "out"],
        // A negative reorder level is ignored in favour of the default threshold
        [5, -1, "low"],
        [15, -1, "ok"],
    ])("%s in stock with reorder level %s is %s", (quantity, reorderLevel, status) => {
        expect(stockStatus(quantity, reorderLevel)).toBe(status);
    });

    it("uses the product's reorder level when it has one", () => {
        expect(lowStockLevel(25)).toBe(25);
        expect(lowStockLevel(0)).toBe(0);
        expect(lowStockLevel(null)).toBe(LOW_STOCK_THRESHOLD);
        expect(lowStockLevel(undefined)).toBe(LOW_STOCK_THRESHOLD);
        expect(lowStockLevel(-5)).toBe(LOW_STOCK_THRESHOLD);
    });

    it("agrees with lowStockLevel on every quantity and reorder level", () => {
        for (const reorderLevel of [null, -1, 0, 3, 10, 25]) {
            for (let quantity = -2; quantity <= 40; quantity += 0.5) {
                const status = stockStatus(quantity, reorderLevel);
                const level = lowStockLevel(reorderLevel);
                const expected = quantity <= 0 ? "out" : (reorderLevel !== null && reorderLevel >= 0 ? quantity <= level : quantity < level) ? "low" : "ok";
                expect(status, `quantity ${quantity}, reorder level ${reorderLevel}`).toBe(expected);
            }
        }
    });
});

describe("return types", () => {
    it("recognises the three return types only", () => {
        expect(Object.keys(RETURN_TYPES).filter(isReturnType)).toHaveLength(3);
        for (const value of ["", "refund", 1, null, undefined, ...INHERITED]) expect(isReturnType(value)).toBe(false);
    });

    it("labels return types and passes unknown ones through", () => {
        expect(returnTypeLabel("sale_reduction_return")).toBe("Sale Reduction Return");
        expect(returnTypeLabel("other")).toBe("other");
        expect(returnTypeLabel("toString")).toBe("toString");
    });
});

describe("expense kinds", () => {
    it("recognises the four kinds only", () => {
        expect(Object.keys(EXPENSE_KINDS).filter(isExpenseKind).sort()).toEqual(["quantity", "return", "salary", "standard"]);
        for (const value of ["", "Standard", 0, null, ...INHERITED]) expect(isExpenseKind(value)).toBe(false);
    });

    it("describes every kind", () => {
        for (const kind of Object.values(EXPENSE_KINDS)) {
            expect(kind.label).toMatch(/\S/);
            expect(kind.description).toMatch(/\S/);
        }
    });
});
