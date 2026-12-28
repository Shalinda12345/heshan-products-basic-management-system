// Deep tests of stock management. Every way a stock level can change (manual in/out, physical counts, invoices and
// their voids, the three kinds of return and their voids, opening stock) is checked against the stock level, the
// ledger row it writes, the activity log entry, and what the read endpoints (levels, ledger, stock report) then show.
// Builds on stock.test.ts (the basics), robustness.test.ts (amount edge cases), concurrency.test.ts and
// integrity.test.ts (mixed business sequences); the model-based and race tests for stock are in stock-model.test.ts.
// Tests named "KNOWN DEFECT" fail today; see the comment above each.
//
// Seed (tests/helpers/test-db.ts): Watalappan(1) 100, Yogurt(2) 50, Curd Pot(3) 5, Ice Cream Tub(4) 20,
// Pudding Cup(5) has no stock row, Milk Toffee(6) 0. Invoice #1 (Mon 2026-10-12) sold 10 Watalappan and 5 Yogurt.
import { describe, expect, it } from "vitest";
import { POST as saveReturn } from "@/app/api/expenses/save-return-expenses/route";
import { PATCH as updateProduct } from "@/app/api/products/[id]/route";
import { POST as createProduct } from "@/app/api/products/route";
import { GET as stockReport } from "@/app/api/reports/stock/route";
import { POST as voidReturn } from "@/app/api/returns/[id]/void/route";
import { POST as voidSale } from "@/app/api/sales/[id]/void/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { POST as countStock } from "@/app/api/stock/adjust/route";
import { GET as movementsGet } from "@/app/api/stock/movements/route";
import { GET as levelsGet, POST as moveStock } from "@/app/api/stock/route";
import { call, get, patch, post, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { activityLog, query, stockOf, type TestUser } from "../helpers/test-db";

const TODAY = "2026-10-13";
const SEEDED_LEVELS = [
    { product_id: 1, quantity: 100 }, { product_id: 2, quantity: 50 }, { product_id: 3, quantity: 5 },
    { product_id: 4, quantity: 20 }, { product_id: 6, quantity: 0 },
];

interface LedgerRow {
    movement_id: number; product_id: number; product_name: string; direction: string; movement_type: string;
    quantity: number; balance_after: number; reference: string | null; note: string | null; movement_date: string; created_by: number | null;
}
interface Level {
    product_id: number; product_name: string; quantity: number; today_in: number; today_out: number;
    unit_price: number | null; unit_cost: number | null; reorder_level: number | null; is_active: boolean; updated_at: string | null;
}
interface ReportRow {
    product_id: number; product_name: string; is_active: boolean; on_hand: number; reorder_level: number; status: "out" | "low" | "ok";
    unit_cost: number | null; unit_price: number | null; stock_value: number | null; retail_value: number | null;
    sold_30d: number; avg_daily: number; days_of_cover: number | null; last_sale: string | null; slow_moving: boolean;
}

const ledger = () => query<LedgerRow>(
    `SELECT movement_id, product_id, product_name, direction, movement_type, quantity, balance_after, reference, note,
            DATE_FORMAT(movement_date, '%Y-%m-%d') AS movement_date, created_by
     FROM stock_movements ORDER BY movement_id`
);
const levelsInDb = () => query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks ORDER BY product_id");

const as = (user?: TestUser | null) => (user === undefined ? undefined : { as: user });
const move = (body: unknown, user?: TestUser | null) => post(moveStock, "/api/stock", body, as(user));
const count = (body: unknown, user?: TestUser | null) => post(countStock, "/api/stock/adjust", body, as(user));
const levels = async (user?: TestUser | null): Promise<Level[]> => (await get(levelsGet, "/api/stock", as(user))).body;
const levelOf = async (id: number, user?: TestUser | null) => (await levels(user)).find((p) => p.product_id === id)!;
const movements = (search = "", user?: TestUser | null) => get(movementsGet, `/api/stock/movements${search}`, as(user));
const report = async (): Promise<{ rows: ReportRow[]; totals: Record<string, number> }> => (await get(stockReport, "/api/reports/stock")).body;
const reportRow = async (id: number) => (await report()).rows.find((r) => r.product_id === id);

const sell = (items: { product_id: number; product_name: string; quantity: number; selling_price: number }[], date = TODAY) =>
    post(saveSale, "/api/sales/save-sales", { customer_name: "Kamal Stores", customer_id: 1, sale_date: date, items });
const voidInvoice = (id: number, reason = "Entered twice") => post(voidSale, `/api/sales/${id}/void`, { reason }, { params: { id: String(id) } });
const makeReturn = (body: Record<string, unknown>) => post(saveReturn, "/api/expenses/save-return-expenses", { expense_date: TODAY, ...body });
const voidAReturn = (id: number, reason = "Counted wrong") => post(voidReturn, `/api/returns/${id}/void`, { reason }, { params: { id: String(id) } });
const editProduct = (id: number, body: Record<string, unknown>) => patch(updateProduct, `/api/products/${id}`, body, { params: { id: String(id) } });

const described = (result: CallResult) => JSON.stringify(result.body);

// A refused request leaves stock, the ledger and the activity log exactly as seeded
async function expectUntouched() {
    expect(await levelsInDb()).toEqual(SEEDED_LEVELS);
    expect(await ledger()).toEqual([]);
    expect(await activityLog()).toEqual([]);
}

// ─── POST /api/stock: what it accepts ─────────────────────────────────────────

describe("POST /api/stock: movement types and directions", () => {
    it.each([
        ["IN", "production", 103],
        ["IN", "adjustment_in", 103],
        ["OUT", "damaged", 97],
        ["OUT", "internal_use", 97],
        ["OUT", "adjustment_out", 97],
    ] as const)("records %s as %s with its own direction and reason", async (direction, movementType, balance) => {
        const result = await move({ product_id: 1, quantity: 3, direction, movement_type: movementType });
        expect(result.status, described(result)).toBe(200);
        expect(result.body).toEqual({
            success: true,
            data: { product_id: 1, quantity: balance, movement_id: 1, direction, movement_type: movementType },
        });
        expect(await ledger()).toEqual([expect.objectContaining({ direction, movement_type: movementType, quantity: 3, balance_after: balance })]);
        expect(await stockOf(1)).toBe(balance);
    });

    it.each([
        ["out", "OUT", "damaged", 97],
        ["Out", "OUT", "damaged", 97],
        ["in", "IN", "production", 103],
    ])('reads direction "%s" as %s, defaulting the reason to %s', async (sent, direction, movementType, balance) => {
        const result = await move({ product_id: 1, quantity: 3, direction: sent });
        expect(result.status, described(result)).toBe(200);
        expect(result.body.data).toMatchObject({ direction, movement_type: movementType, quantity: balance });
    });

    it("treats a missing direction and a null reason as a production stock-in", async () => {
        const result = await move({ product_id: 1, quantity: 3, movement_type: null });
        expect(result.status, described(result)).toBe(200);
        expect(result.body.data).toMatchObject({ direction: "IN", movement_type: "production" });
    });

    const AUTOMATIC = ["sale", "sale_void", "sale_return", "sale_return_reversal", "write_off", "write_off_reversal", "opening_balance"];
    it.each(AUTOMATIC.flatMap((type) => [["IN", type], ["OUT", type]]))(
        "refuses a %s movement typed by hand as %s, which only its own screen may record",
        async (direction, movementType) => {
            const result = await move({ product_id: 1, quantity: 1, direction, movement_type: movementType });
            expect(result.status).toBe(400);
            expect(result.body.error).toMatch(/must be one of/);
            await expectUntouched();
        }
    );

    it.each([
        ["an empty reason", ""],
        ["a reason in capitals", "PRODUCTION"],
        ["an inherited object key", "toString"],
        ["__proto__", "__proto__"],
        ["constructor", "constructor"],
        ["a number", 1],
        ["a list", ["production"]],
    ])("refuses %s as the reason", async (_label, movementType) => {
        const result = await move({ product_id: 1, quantity: 1, movement_type: movementType });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe('Movement type for stock in must be one of "production", "adjustment_in".');
        await expectUntouched();
    });

    it("names the stock-out reasons when a stock-in reason is sent with OUT", async () => {
        const result = await move({ product_id: 1, quantity: 1, direction: "OUT", movement_type: "production" });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe('Movement type for stock out must be one of "damaged", "internal_use", "adjustment_out".');
    });

    it.each([["an empty string", ""], ["null", null], ["true", true], ["a number", 1], ["SIDEWAYS", "SIDEWAYS"], ["INOUT", "INOUT"]])(
        "refuses %s as the direction", async (_label, direction) => {
            const result = await move({ product_id: 1, quantity: 1, direction });
            expect(result.status).toBe(400);
            expect(result.body.error).toBe('Direction must be "IN" or "OUT".');
            await expectUntouched();
        }
    );
});

describe("POST /api/stock: quantities and products", () => {
    it.each([
        ["one cent", 0.01, 100.01],
        ["a fraction", 2.5, 102.5],
        ["a numeric string", "7", 107],
        ["a numeric string with spaces", " 7 ", 107],
    ])("accepts %s", async (_label, quantity, balance) => {
        const result = await move({ product_id: 1, quantity });
        expect(result.status, described(result)).toBe(200);
        expect(await stockOf(1)).toBe(balance);
        expect(await invariantViolations(new Map(SEEDED_LEVELS.map((l) => [l.product_id, l.quantity])))).toEqual([]);
    });

    it.each([
        ["zero", 0], ["minus zero", -0], ["a negative cent", -0.01], ["a negative number", -5],
        ["null", null], ["an empty string", ""], ["text", "five"], ['"Infinity"', "Infinity"], ['"NaN"', "NaN"],
        ["a decimal comma", "1,5"], ["an object", {}],
    ])("refuses a quantity of %s", async (_label, quantity) => {
        const result = await move({ product_id: 1, quantity });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe("Product ID and a positive quantity are required.");
        await expectUntouched();
    });

    it.each([
        ["0", 0], ["-1", -1], ["1.5", 1.5], ["text", "one"], ["an empty string", ""], ["null", null], ['"Infinity"', "Infinity"],
    ])("refuses a product id of %s", async (_label, productId) => {
        const result = await move({ product_id: productId, quantity: 1 });
        expect(result.status).toBe(400);
        await expectUntouched();
    });

    it.each([["999", 999], ["2^31", 2 ** 31], ["2^53 + 2", 2 ** 53 + 2], ["1e300", 1e300]])(
        "answers 404 for an unknown product id of %s", async (_label, productId) => {
            const result = await move({ product_id: productId, quantity: 1 });
            expect(result.status, described(result)).toBe(404);
            await expectUntouched();
        }
    );

    // Number() reads true as 1 and [3] as 3, and recordStockMovement only checks the result
    // (app/services/stock.ts:77-83), so {"product_id": true, "quantity": [3]} moves 3 units of product 1.
    // No screen sends these; a client bug or a hand-written request does. The rest of the API (positiveNumber,
    // positiveId) has the same gap for booleans. Fix: accept only numbers and non-blank numeric strings.
    it.fails.each([
        ["product id true", { product_id: true, quantity: 1 }],
        ["product id [1]", { product_id: [1], quantity: 1 }],
        ["quantity true", { product_id: 1, quantity: true }],
        ["quantity [3]", { product_id: 1, quantity: [3] }],
    ])("KNOWN DEFECT: refuses %s instead of reading it as a number", async (_label, body) => {
        const result = await move(body);
        expect(result.status).toBe(400);
        await expectUntouched();
    });

    it("refuses a stock-out for a product with no stock row, in its own words", async () => {
        const result = await move({ product_id: 5, quantity: 1, direction: "OUT", movement_type: "internal_use" });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe('No stock record found for "Pudding Cup".');
        expect(await stockOf(5)).toBeNull();
    });

    it("lets a stock-out take exactly everything, and not one cent more", async () => {
        expect((await move({ product_id: 3, quantity: 5.01, direction: "OUT" })).status).toBe(400);
        const result = await move({ product_id: 3, quantity: 5, direction: "OUT" });
        expect(result.status).toBe(200);
        expect(result.body.data.quantity).toBe(0);
        expect((await move({ product_id: 3, quantity: 0.01, direction: "OUT" })).body.error)
            .toBe('Insufficient stock for "Curd Pot". Available: 0, Requested: 0.01');
    });

    it("refuses a stock-out from a product that is already at zero", async () => {
        const result = await move({ product_id: 6, quantity: 1, direction: "OUT" });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe('Insufficient stock for "Milk Toffee". Available: 0, Requested: 1');
    });

    // Quantities are DOUBLE(10,2). The ledger row stores 0.004 as 0.00 while the stock row adds 0.004 and rounds
    // back to the same level (app/services/stockLedger.ts:63-65,76), so the request answers success and leaves a
    // ledger movement of 0, which tests/helpers/invariants.ts forbids ("ledger movement of zero or less").
    // Fix: round quantities to cents first and refuse anything that rounds to 0 (or more than two decimals).
    it.fails.each([["IN", 0.004], ["OUT", 0.004], ["IN", 0.001]] as const)(
        "KNOWN DEFECT: a %s movement of %s units (less than a cent) is refused, not stored as a movement of 0",
        async (direction, quantity) => {
            const baseline = await stockBaseline();
            const result = await move({ product_id: 1, quantity, direction, movement_type: direction === "IN" ? "production" : "damaged" });
            expect([200, 400]).toContain(result.status);
            expect(await invariantViolations(baseline)).toEqual([]);
        }
    );
});

describe("POST /api/stock: dates, notes and request bodies", () => {
    it.each([
        ["today", TODAY, TODAY],
        ["left blank (today)", "", TODAY],
        ["last year", "2025-12-31", "2025-12-31"],
        ["a leap day", "2024-02-29", "2024-02-29"],
        ["long ago", "1999-01-01", "1999-01-01"],
    ])("dates a movement %s", async (_label, sent, stored) => {
        const result = await move({ product_id: 1, quantity: 1, movement_date: sent });
        expect(result.status, described(result)).toBe(200);
        expect((await ledger())[0].movement_date).toBe(stored);
    });

    it.each([
        ["a day that does not exist", "2025-02-29"], ["month 13", "2026-13-01"], ["day 32", "2026-10-32"],
        ["a timestamp", "2026-10-13T00:00:00"], ["day-month-year", "13-10-2026"], ["slashes", "2026/10/13"],
        ["a leading space", " 2026-10-13"], ["a number", 20261013], ["null", null], ["text", "today"],
    ])("refuses %s as the date", async (_label, movementDate) => {
        const result = await move({ product_id: 1, quantity: 1, movement_date: movementDate });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe("Movement date must be a valid YYYY-MM-DD date.");
        await expectUntouched();
    });

    it.each([["tomorrow", "2026-10-14"], ["next year", "2027-01-01"]])("refuses %s", async (_label, movementDate) => {
        const result = await move({ product_id: 1, quantity: 1, movement_date: movementDate });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe("Movement date cannot be in the future.");
        await expectUntouched();
    });

    it("trims the note, and stores a blank one as no note", async () => {
        await move({ product_id: 1, quantity: 1, note: "   Morning batch  " });
        await move({ product_id: 1, quantity: 1, note: "    " });
        expect((await ledger()).map((m) => m.note)).toEqual(["Morning batch", null]);
    });

    it("keeps the first 255 characters of a long note", async () => {
        const result = await move({ product_id: 1, quantity: 1, note: "x".repeat(300) });
        expect(result.status).toBe(200);
        expect((await ledger())[0].note).toBe("x".repeat(255));
    });

    it("stores notes with quotes, SQL and non-Latin text exactly as typed", async () => {
        const notes = ["'; DROP TABLE stocks; --", 'He said "fresh"', "කිරි පැණි 🍮", "<script>alert(1)</script>"];
        for (const note of notes) expect((await move({ product_id: 1, quantity: 1, note })).status).toBe(200);
        expect((await ledger()).map((m) => m.note)).toEqual(notes);
        expect(await stockOf(1)).toBe(104);
    });

    it.each([["not JSON", "quantity=5"], ["a list", "[]"], ["null", "null"], ["a number", "5"], ["a string", '"stock"'], ["nothing", ""]])(
        "refuses a body that is %s", async (_label, body) => {
            const result = await move(body);
            expect(result.status).toBe(400);
            expect(result.body.error).toBe("The request body must be a JSON object.");
            await expectUntouched();
        }
    );

    it("ignores fields it does not know, including a balance the client would like to set", async () => {
        const result = await move({ product_id: 1, quantity: 1, balance_after: 5000, created_by: 2, reference: "Forged", stock_id: 9 });
        expect(result.status).toBe(200);
        expect(await ledger()).toEqual([expect.objectContaining({ balance_after: 101, created_by: 1, reference: "Manual entry" })]);
    });
});

describe("who may move and count stock", () => {
    it.each(["admin", "owner", "manager", "staff"] as const)("%s can see levels and the ledger and record stock in and out", async (user) => {
        expect((await get(levelsGet, "/api/stock", { as: user })).status).toBe(200);
        expect((await movements("", user)).status).toBe(200);
        expect((await move({ product_id: 1, quantity: 2 }, user)).status).toBe(200);
        expect((await move({ product_id: 1, quantity: 1, direction: "OUT" }, user)).status).toBe(200);
        expect(await stockOf(1)).toBe(101);
    });

    it.each([["admin", 200], ["owner", 200], ["manager", 200], ["staff", 403]] as const)("%s counting stock gets %s", async (user, status) => {
        expect((await count({ product_id: 1, counted_quantity: 90 }, user)).status).toBe(status);
        expect(await stockOf(1)).toBe(status === 200 ? 90 : 100);
    });

    it.each([["nobody signed in", null], ["a deactivated account", "disabled"]] as const)("%s can do nothing", async (_label, user) => {
        expect((await get(levelsGet, "/api/stock", { as: user })).status).toBe(401);
        expect((await movements("", user)).status).toBe(401);
        expect((await move({ product_id: 1, quantity: 1 }, user)).status).toBe(401);
        expect((await count({ product_id: 1, counted_quantity: 1 }, user)).status).toBe(401);
        await expectUntouched();
    });

    it("records who made each movement, and the ledger names them", async () => {
        await move({ product_id: 1, quantity: 1 }, "staff");
        await count({ product_id: 2, counted_quantity: 49 }, "manager");
        expect((await ledger()).map((m) => m.created_by)).toEqual([4, 3]);
        expect((await movements()).body.map((m: { created_by_name: string }) => m.created_by_name)).toEqual(["Mala Manager", "Saman Staff"]);
    });
});

describe("inactive products", () => {
    const deactivate = (id: number) => query("UPDATE products SET is_active = 0 WHERE product_id = ?", [id]);

    it.each([["production", "IN"], ["adjustment_in", "in"]])("can't receive stock as %s", async (movementType, direction) => {
        await deactivate(2);
        const result = await move({ product_id: 2, quantity: 1, direction, movement_type: movementType });
        expect(result.status).toBe(400);
        expect(result.body.error).toMatch(/"Yogurt" is inactive/);
        await expectUntouched();
    });

    it("can still be counted, up or down, and written off", async () => {
        await deactivate(2);
        expect((await count({ product_id: 2, counted_quantity: 60 })).status).toBe(200);
        expect((await count({ product_id: 2, counted_quantity: 55 })).status).toBe(200);
        expect((await move({ product_id: 2, quantity: 5, direction: "OUT", movement_type: "damaged" })).status).toBe(200);
        expect((await ledger()).map((m) => [m.movement_type, m.quantity, m.balance_after])).toEqual([
            ["adjustment_in", 10, 60], ["adjustment_out", 5, 55], ["damaged", 5, 50],
        ]);
    });

    it("get their stock back when an invoice that sold them is voided", async () => {
        await deactivate(1);
        expect((await voidInvoice(1)).status).toBe(200);
        expect(await stockOf(1)).toBe(110);
    });

    it("stay in GET /api/stock, marked inactive", async () => {
        await deactivate(4);
        expect(await levelOf(4)).toMatchObject({ product_name: "Ice Cream Tub", quantity: 20, is_active: false });
    });
});

// ─── Ledger and audit trail for every source of movement ──────────────────────

describe("the ledger and activity log tell the same story as the stock level", () => {
    it("a manual stock-in", async () => {
        const result = await move({ product_id: 3, quantity: 7, note: " Morning batch ", movement_date: "2026-10-12" });
        expect(result.body.data).toEqual({ product_id: 3, quantity: 12, movement_id: 1, direction: "IN", movement_type: "production" });
        expect(await ledger()).toEqual([{
            movement_id: 1, product_id: 3, product_name: "Curd Pot", direction: "IN", movement_type: "production", quantity: 7, balance_after: 12,
            reference: "Manual entry", note: "Morning batch", movement_date: "2026-10-12", created_by: 1,
        }]);
        expect(await activityLog()).toEqual([expect.objectContaining({
            user_id: 1, action: "stock.movement", entity_type: "product", entity_id: "3",
            summary: "Stock in: +7 Curd Pot (Production / Received), balance 12. Note: Morning batch",
            details: { movement_id: 1, direction: "IN", movement_type: "production", quantity: 7, balance_after: 12, movement_date: "2026-10-12", note: "Morning batch" },
        })]);
    });

    it("a manual stock-out", async () => {
        await move({ product_id: 2, quantity: 4, direction: "OUT", movement_type: "internal_use" }, "staff");
        expect(await activityLog()).toEqual([expect.objectContaining({
            user_id: 4, action: "stock.movement",
            summary: "Stock out: −4 Yogurt (Internal Use), balance 46",
            details: { movement_id: 1, direction: "OUT", movement_type: "internal_use", quantity: 4, balance_after: 46, movement_date: TODAY, note: null },
        })]);
    });

    it("a refused movement writes nothing at all", async () => {
        await move({ product_id: 3, quantity: 6, direction: "OUT" });
        await move({ product_id: 999, quantity: 1 });
        await expectUntouched();
    });

    it("a new product's opening stock, kept out of today's totals", async () => {
        const created = await post(createProduct, "/api/products", { product_name: "Jelly Cup", opening_stock: 40 });
        expect(created.status, described(created)).toBe(201);
        expect(await ledger()).toEqual([{
            movement_id: 1, product_id: 7, product_name: "Jelly Cup", direction: "IN", movement_type: "opening_balance", quantity: 40, balance_after: 40,
            reference: "Opening stock", note: null, movement_date: TODAY, created_by: 1,
        }]);
        expect(await levelOf(7)).toMatchObject({ quantity: 40, today_in: 0, today_out: 0 });
    });

    it("a new product without opening stock has no stock row and no ledger rows, and shows 0", async () => {
        expect((await post(createProduct, "/api/products", { product_name: "Jelly Cup" })).status).toBe(201);
        expect(await stockOf(7)).toBeNull();
        expect(await ledger()).toEqual([]);
        expect(await levelOf(7)).toMatchObject({ quantity: 0, updated_at: null });
    });

    it("an invoice and its void: sold on the invoice date, put back on the day it is voided", async () => {
        const sale = await sell([{ product_id: 1, product_name: "Watalappan", quantity: 3, selling_price: 150 }], "2026-10-12");
        expect(sale.status, described(sale)).toBe(201);
        expect((await voidInvoice(7, "Customer cancelled")).status).toBe(200);
        expect(await ledger()).toEqual([
            expect.objectContaining({ direction: "OUT", movement_type: "sale", quantity: 3, balance_after: 97, reference: "Sale #7", note: "Kamal Stores", movement_date: "2026-10-12" }),
            expect.objectContaining({ direction: "IN", movement_type: "sale_void", quantity: 3, balance_after: 100, reference: "Sale #7", note: "Invoice voided: Customer cancelled", movement_date: TODAY, created_by: 1 }),
        ]);
        expect(await stockOf(1)).toBe(100);
    });

    it("voiding an invoice puts back only what its returns left on it", async () => {
        // 4 of invoice #1's 10 Watalappan come back as a sale return first
        const ret = await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1 });
        expect(ret.status, described(ret)).toBeLessThan(300);
        expect((await voidInvoice(1)).status).toBe(200);
        expect((await ledger()).map((m) => [m.product_id, m.movement_type, m.quantity, m.balance_after])).toEqual([
            [1, "sale_return", 4, 104], [1, "sale_void", 6, 110], [2, "sale_void", 5, 55],
        ]);
        // Every unit invoice #1 sold is back, exactly once
        expect([await stockOf(1), await stockOf(2)]).toEqual([110, 55]);
    });

    it("voiding an invoice skips a line that was fully returned", async () => {
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 10, sale_per_unit_amount: 150, product_id: 1 });
        const voided = await voidInvoice(1);
        expect(voided.body.data).toEqual({ sale_id: 1, restored: [{ product_name: "Yogurt", quantity: 5 }] });
        expect((await ledger()).map((m) => [m.product_id, m.movement_type, m.quantity])).toEqual([[1, "sale_return", 10], [2, "sale_void", 5]]);
        expect(await stockOf(1)).toBe(110);
    });

    it("a stock expense return and its void", async () => {
        const ret = await makeReturn({ return_type: "stock_expense_return", product_id: 2, product_name: "Yogurt", quantity: 3, per_unit_amount: 80 });
        expect(ret.status, described(ret)).toBeLessThan(300);
        expect((await voidAReturn(1, "Counted wrong")).status).toBe(200);
        expect(await ledger()).toEqual([
            expect.objectContaining({ product_id: 2, direction: "OUT", movement_type: "write_off", quantity: 3, balance_after: 47, reference: "Expense #6", note: null, movement_date: TODAY }),
            expect.objectContaining({ product_id: 2, direction: "IN", movement_type: "write_off_reversal", quantity: 3, balance_after: 50, reference: "Return #1", note: "Counted wrong", movement_date: TODAY }),
        ]);
    });

    it("a stock expense return larger than the stock is refused, and leaves no expense behind", async () => {
        const ret = await makeReturn({ return_type: "stock_expense_return", product_id: 3, product_name: "Curd Pot", quantity: 6, per_unit_amount: 100 });
        expect(ret.status).toBe(400);
        expect(ret.body.message).toBe("Insufficient stock. Available: 5, requested: 6.");
        expect(await query("SELECT COUNT(*) n FROM expenses")).toEqual([{ n: 5 }]);
        await expectUntouched();
    });

    it("a stock expense return names the product it took stock from, not the name the client sent", async () => {
        await makeReturn({ return_type: "stock_expense_return", product_id: 2, product_name: "Something Else", quantity: 1, per_unit_amount: 80 });
        expect((await ledger())[0]).toMatchObject({ product_id: 2, product_name: "Yogurt" });
    });

    it("a sale reduction return and its void", async () => {
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1 });
        expect((await voidAReturn(1, "Wrong invoice")).status).toBe(200);
        expect(await ledger()).toEqual([
            expect.objectContaining({ product_id: 1, direction: "IN", movement_type: "sale_return", quantity: 4, balance_after: 104, reference: "Sale #1", note: null }),
            expect.objectContaining({ product_id: 1, direction: "OUT", movement_type: "sale_return_reversal", quantity: 4, balance_after: 100, reference: "Return #1", note: "Wrong invoice" }),
        ]);
    });

    it("a sale return credited to a different product moves that product's stock, both ways", async () => {
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 2 });
        expect([await stockOf(1), await stockOf(2)]).toEqual([100, 54]);
        expect((await ledger())[0]).toMatchObject({ product_id: 2, product_name: "Yogurt", movement_type: "sale_return", note: 'Returned as "Watalappan"' });
        await voidAReturn(1);
        expect([await stockOf(1), await stockOf(2)]).toEqual([100, 50]);
    });

    it("a sale return can't be credited to a product with no stock row, and leaves the invoice as it was", async () => {
        const ret = await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 5 });
        expect(ret.status).toBe(400);
        expect(ret.body.message).toBe("No stock record found for product ID 5.");
        expect(await query("SELECT quantity, total FROM sale_items WHERE sale_id = 1 AND product_id = 1")).toEqual([{ quantity: 10, total: 1500 }]);
        expect(await stockOf(5)).toBeNull();
    });

    it("a sale reduction expense return writes the goods off without touching stock", async () => {
        const ret = await makeReturn({
            return_type: "sale_reduction_expense_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 2, sale_per_unit_amount: 150, expense_per_unit_amount: 90,
        });
        expect(ret.status, described(ret)).toBeLessThan(300);
        expect(await ledger()).toEqual([]);
        expect(await stockOf(1)).toBe(100);
    });

    it("a return can't be voided once the stock it put back has gone, and nothing changes", async () => {
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1 });
        await count({ product_id: 1, counted_quantity: 2 });
        const voided = await voidAReturn(1);
        expect(voided.status).toBeGreaterThanOrEqual(400);
        expect(voided.status).toBeLessThan(500);
        expect(voided.body.message).toBe("Cannot reverse return #1: it put 4 × Watalappan into stock, but only 2 are left.");
        expect(await stockOf(1)).toBe(2);
        expect(await query("SELECT status FROM returns WHERE return_id = 1")).toEqual([{ status: "posted" }]);
    });

    it("keeps each movement's product name as it was, after the product is renamed", async () => {
        await move({ product_id: 1, quantity: 1 });
        expect((await editProduct(1, { product_name: "Coconut Pudding" })).status).toBe(200);
        await move({ product_id: 1, quantity: 1 });
        expect((await ledger()).map((m) => m.product_name)).toEqual(["Watalappan", "Coconut Pudding"]);
        expect((await levelOf(1)).product_name).toBe("Coconut Pudding");
    });

    it("after a mix of every kind of movement, the ledger replays to every stock level", async () => {
        const baseline = await stockBaseline();
        await move({ product_id: 1, quantity: 12.5 });
        await move({ product_id: 2, quantity: 3, direction: "OUT", movement_type: "damaged" });
        await count({ product_id: 3, counted_quantity: 9 });
        await count({ product_id: 5, counted_quantity: 4 });
        await sell([{ product_id: 1, product_name: "Watalappan", quantity: 20, selling_price: 150 }, { product_id: 4, product_name: "Ice Cream Tub", quantity: 2, selling_price: 900 }]);
        await makeReturn({ return_type: "stock_expense_return", product_id: 4, product_name: "Ice Cream Tub", quantity: 1, per_unit_amount: 500 });
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 7, sale_product_name: "Watalappan", sale_quantity: 5, sale_per_unit_amount: 150, product_id: 1 });
        await voidAReturn(1);
        await voidInvoice(7);
        await post(createProduct, "/api/products", { product_name: "Jelly Cup", opening_stock: 8 });
        expect(await invariantViolations(baseline)).toEqual([]);
        // 100 + 12.5 − 20 + 5 (return) + 15 (void puts back the 15 left on the line)
        expect(await levelsInDb()).toEqual([
            { product_id: 1, quantity: 112.5 }, { product_id: 2, quantity: 47 }, { product_id: 3, quantity: 9 },
            { product_id: 4, quantity: 20 }, { product_id: 5, quantity: 4 }, { product_id: 6, quantity: 0 }, { product_id: 7, quantity: 8 },
        ]);
        // What the screens show agrees with the database
        const shown = await levels();
        for (const { product_id, quantity } of await levelsInDb()) expect(shown.find((p) => p.product_id === product_id)!.quantity).toBe(quantity);
        const api = (await movements("?limit=500")).body as LedgerRow[];
        expect(api.map((m) => m.movement_id)).toEqual((await ledger()).map((m) => m.movement_id).reverse());
    });
});

// ─── Stock counts ─────────────────────────────────────────────────────────────

describe("POST /api/stock/adjust (stock counts)", () => {
    it("answers with the before, the count and the difference, and logs all three", async () => {
        const result = await count({ product_id: 1, counted_quantity: 96 });
        expect(result.body).toEqual({
            success: true, message: "Stock corrected to the count.",
            data: { product_id: 1, before: 100, counted: 96, difference: -4, movement_id: 1 },
        });
        expect(await ledger()).toEqual([expect.objectContaining({
            direction: "OUT", movement_type: "adjustment_out", quantity: 4, balance_after: 96, reference: "Stock count", note: "Counted 96 (system had 100)", movement_date: TODAY,
        })]);
        expect(await activityLog()).toEqual([expect.objectContaining({
            action: "stock.count", entity_type: "product", entity_id: "1",
            summary: "Stock count for Watalappan: system 100, counted 96 (−4)",
            details: { before: 100, counted: 96, difference: -4, movement_id: 1, movement_date: TODAY, note: null },
        })]);
    });

    it("corrects upwards", async () => {
        const result = await count({ product_id: 3, counted_quantity: 12, note: "  Found a crate  " });
        expect(result.body.data).toMatchObject({ before: 5, counted: 12, difference: 7 });
        expect(await ledger()).toEqual([expect.objectContaining({ direction: "IN", movement_type: "adjustment_in", quantity: 7, balance_after: 12, note: "Found a crate" })]);
        expect((await activityLog())[0].summary).toBe("Stock count for Curd Pot: system 5, counted 12 (+7). Note: Found a crate");
    });

    it("writes off everything when the shelf is counted empty", async () => {
        await count({ product_id: 1, counted_quantity: 0 });
        expect(await stockOf(1)).toBe(0);
        expect(await levelOf(1)).toMatchObject({ quantity: 0, today_out: 100 });
    });

    it("counting a product with no stock row as 0 creates nothing, but is still logged", async () => {
        const result = await count({ product_id: 5, counted_quantity: 0 });
        expect(result.body).toMatchObject({ message: "The count matches the system; nothing to correct.", data: { before: 0, difference: 0, movement_id: null } });
        expect(await stockOf(5)).toBeNull();
        expect(await ledger()).toEqual([]);
        expect((await activityLog()).map((e) => e.summary)).toEqual(["Stock count for Pudding Cup: 0, matches the system"]);
    });

    it("the same count twice corrects once", async () => {
        await count({ product_id: 1, counted_quantity: 96 });
        const again = await count({ product_id: 1, counted_quantity: 96 });
        expect(again.body.data).toMatchObject({ before: 96, difference: 0, movement_id: null });
        expect(await ledger()).toHaveLength(1);
    });

    it("compares to the cent, so floating-point noise is not a difference", async () => {
        await query("UPDATE stocks SET quantity = 0.3 WHERE product_id = 3");
        expect((await count({ product_id: 3, counted_quantity: 0.1 + 0.2 })).body.data).toMatchObject({ difference: 0, movement_id: null });
        const cent = await count({ product_id: 3, counted_quantity: 0.31 });
        expect(cent.body.data).toMatchObject({ difference: 0.01 });
        expect(await stockOf(3)).toBe(0.31);
    });

    it.each([["a numeric string", "42", 42], ["a fraction", 7.5, 7.5]])("accepts %s as the count", async (_label, counted, level) => {
        expect((await count({ product_id: 1, counted_quantity: counted })).status).toBe(200);
        expect(await stockOf(1)).toBe(level);
    });

    it.each([["left blank", "", TODAY], ["null", null, TODAY], ["back-dated", "2026-10-01", "2026-10-01"]])(
        "dates a count %s", async (_label, movementDate, stored) => {
            expect((await count({ product_id: 1, counted_quantity: 90, movement_date: movementDate })).status).toBe(200);
            expect((await ledger())[0].movement_date).toBe(stored);
        }
    );

    it.each([
        ["an impossible date", { movement_date: "2026-02-30" }, "Count date must be a valid date (YYYY-MM-DD)."],
        ["a timestamp", { movement_date: "2026-10-13T08:00:00" }, "Count date must be a valid date (YYYY-MM-DD)."],
        ["a number as the date", { movement_date: 20261013 }, "Count date must be a valid date (YYYY-MM-DD)."],
        ["a future date", { movement_date: "2026-10-14" }, "Count date cannot be in the future."],
        ["a negative count", { counted_quantity: -0.01 }, "Counted quantity must be a number of 0 or more."],
        ["a null count", { counted_quantity: null }, "Counted quantity must be a number of 0 or more."],
        ["a text count", { counted_quantity: "lots" }, "Counted quantity must be a number of 0 or more."],
        ['an "Infinity" count', { counted_quantity: "Infinity" }, "Counted quantity must be a number of 0 or more."],
        ["a note that is too long", { note: "n".repeat(256) }, "Note must be at most 255 characters."],
        ["a text product id", { product_id: "abc" }, "Invalid product."],
        ["a fractional product id", { product_id: 1.5 }, "Invalid product."],
        ["product id 0", { product_id: 0 }, "Invalid product."],
    ])("refuses %s", async (_label, overrides, message) => {
        const result = await count({ product_id: 1, counted_quantity: 90, ...overrides });
        expect(result.status).toBe(400);
        expect(result.body.error).toBe(message);
        await expectUntouched();
    });

    it("accepts a note of exactly 255 characters", async () => {
        expect((await count({ product_id: 1, counted_quantity: 90, note: "n".repeat(255) })).status).toBe(200);
        expect((await ledger())[0].note).toHaveLength(255);
    });

    it("answers 404 for an unknown product", async () => {
        expect((await count({ product_id: 999, counted_quantity: 1 })).status).toBe(404);
        await expectUntouched();
    });

    // Number(true) is 1: countStock checks only the result (app/services/stock.ts:150-153) and positiveId reads
    // true as product 1 (app/lib/validation.ts:51-55), so {"product_id": true, "counted_quantity": true} writes
    // off 99 Watalappan. Fix: accept only numbers and non-blank numeric strings (see robustness.test.ts as well).
    it.fails.each([
        ["count true", { product_id: 3, counted_quantity: true }],
        ["product id true", { product_id: true, counted_quantity: 1 }],
    ])("KNOWN DEFECT: refuses %s instead of reading it as 1", async (_label, body) => {
        const result = await count(body);
        expect(result.status).toBe(400);
        await expectUntouched();
    });
});

// ─── Reading stock ────────────────────────────────────────────────────────────

describe("GET /api/stock", () => {
    it("shows unit costs only to roles that see margins", async () => {
        await query("UPDATE products SET unit_cost = 90, unit_price = 150, reorder_level = 25 WHERE product_id = 1");
        for (const user of ["admin", "owner", "manager"] as const) {
            expect(await levelOf(1, user), user).toMatchObject({ unit_cost: 90, unit_price: 150, reorder_level: 25 });
        }
        expect(await levelOf(1, "staff")).toMatchObject({ unit_cost: null, unit_price: 150, reorder_level: 25 });
    });

    it("answers numbers as numbers, and is never cached", async () => {
        await move({ product_id: 1, quantity: 2.5 });
        const result = await get(levelsGet, "/api/stock");
        expect(result.headers.get("cache-control")).toContain("no-store");
        for (const row of result.body as Level[]) {
            for (const key of ["product_id", "quantity", "today_in", "today_out"] as const) expect(typeof row[key], `${row.product_name}.${key}`).toBe("number");
            expect(typeof row.is_active).toBe("boolean");
        }
        expect((await levelOf(1)).quantity).toBe(102.5);
    });

    it("totals today's ins and outs from every source, by business date", async () => {
        // Watalappan: sold 3 today, the sale voided today, then counted 10 short
        await sell([{ product_id: 1, product_name: "Watalappan", quantity: 3, selling_price: 150 }]);
        await voidInvoice(7);
        await count({ product_id: 1, counted_quantity: 90 });
        // Yogurt: received 10 back-dated, and sold 2 on yesterday's date: neither is today's business
        await move({ product_id: 2, quantity: 10, movement_date: "2026-10-01" });
        await sell([{ product_id: 2, product_name: "Yogurt", quantity: 2, selling_price: 80 }], "2026-10-12");
        // Curd Pot: written off by a return today
        await makeReturn({ return_type: "stock_expense_return", product_id: 3, product_name: "Curd Pot", quantity: 1, per_unit_amount: 100 });
        // A new product's opening stock is not today's activity
        await post(createProduct, "/api/products", { product_name: "Jelly Cup", opening_stock: 40 });

        const shown = await levels();
        const pick = (id: number) => { const p = shown.find((row) => row.product_id === id)!; return [p.quantity, p.today_in, p.today_out]; };
        expect(pick(1)).toEqual([90, 3, 13]);
        expect(pick(2)).toEqual([58, 0, 0]);
        expect(pick(3)).toEqual([4, 0, 1]);
        expect(pick(4)).toEqual([20, 0, 0]);
        expect(pick(7)).toEqual([40, 0, 0]);
    });

    it("voiding an old invoice today counts as today's stock in", async () => {
        await voidInvoice(1);
        expect((await levelOf(1)).today_in).toBe(10);
        expect((await levelOf(2)).today_in).toBe(5);
    });
});

describe("GET /api/stock/movements", () => {
    // Inserts `n` ledger rows directly: ids 1..n, alternating products 1 and 2 and directions
    async function bulkLedger(n: number) {
        const rows = Array.from({ length: n }, (_, i) => [
            i % 2 ? 2 : 1, i % 2 ? "Yogurt" : "Watalappan", i % 3 ? "IN" : "OUT", i % 3 ? "production" : "damaged", 1, 100, TODAY,
        ]);
        await query("INSERT INTO stock_movements (product_id, product_name, direction, movement_type, quantity, balance_after, movement_date) VALUES ?", [rows]);
    }

    it("pages the newest rows: 100 by default, 1 to 500 on request", async () => {
        await bulkLedger(600);
        const ids = async (search: string) => (await movements(search)).body.map((m: LedgerRow) => m.movement_id);
        const byDefault = await ids("");
        expect(byDefault).toHaveLength(100);
        expect(byDefault[0]).toBe(600);
        expect(byDefault[99]).toBe(501);
        expect(await ids("?limit=1")).toEqual([600]);
        const most = await ids("?limit=500");
        expect(most).toHaveLength(500);
        expect(most).toEqual([...most].sort((a: number, b: number) => b - a));
    });

    it.each([
        "limit=0", "limit=501", "limit=1.5", "limit=-1", "limit=abc", "limit=",
        "product_id=0", "product_id=-1", "product_id=1.5", "product_id=abc", "product_id=", "product_id=1%20OR%201=1",
        "direction=", "direction=UP", "direction=INOUT",
        "from=2026-02-30", "from=2026/10/01", "from=", "to=13-10-2026", "to=",
    ])("refuses ?%s with 400", async (search) => {
        const result = await movements(`?${search}`);
        expect(result.status).toBe(400);
        expect(result.body.error).toMatch(/^Invalid parameter/);
    });

    it("combines filters, with both ends of the date range included", async () => {
        await move({ product_id: 1, quantity: 1, movement_date: "2026-10-01" });
        await move({ product_id: 1, quantity: 1, direction: "OUT", movement_date: "2026-10-05" });
        await move({ product_id: 2, quantity: 1, movement_date: "2026-10-05" });
        await move({ product_id: 1, quantity: 1, movement_date: "2026-10-10" });
        await move({ product_id: 1, quantity: 1 });
        const ids = async (search: string) => (await movements(search)).body.map((m: LedgerRow) => m.movement_id);
        expect(await ids("?product_id=1&from=2026-10-01&to=2026-10-10")).toEqual([4, 2, 1]);
        expect(await ids("?product_id=1&direction=in&from=2026-10-05")).toEqual([5, 4]);
        expect(await ids("?from=2026-10-05&to=2026-10-05")).toEqual([3, 2]);
        expect(await ids("?product_id=2&direction=OUT")).toEqual([]);
        expect(await ids("?product_id=6")).toEqual([]);
        expect(await ids("?unknown=1&page=4")).toEqual([5, 4, 3, 2, 1]);
    });

    it("answers a range that ends before it starts with nothing, never an error", async () => {
        await move({ product_id: 1, quantity: 1 });
        const result = await movements("?from=2026-10-13&to=2026-10-01");
        expect([200, 400]).toContain(result.status);
        if (result.status === 200) expect(result.body).toEqual([]);
    });

    it("lists by entry order, so a back-dated entry made last comes first", async () => {
        await move({ product_id: 1, quantity: 1 });
        await move({ product_id: 1, quantity: 1, movement_date: "2026-01-01" });
        expect((await movements()).body.map((m: LedgerRow) => m.movement_id)).toEqual([2, 1]);
    });

    it("answers numbers as numbers and names who made each row, if anyone", async () => {
        await move({ product_id: 1, quantity: 2.25 }, "owner");
        await query("INSERT INTO stock_movements (product_id, product_name, direction, movement_type, quantity, balance_after, movement_date, created_by) VALUES (2,'Yogurt','IN','production',1,51,?,NULL), (2,'Yogurt','IN','production',1,52,?,99)", [TODAY, TODAY]);
        const result = await movements();
        expect(result.headers.get("cache-control")).toContain("no-store");
        expect(result.body.map((m: { created_by_name: string | null }) => m.created_by_name)).toEqual([null, null, "Oshan Owner"]);
        expect(result.body[2]).toMatchObject({ quantity: 2.25, balance_after: 102.25, direction: "IN", movement_type: "production", product_name: "Watalappan" });
        expect(typeof result.body[2].quantity).toBe("number");
        expect(typeof result.body[2].balance_after).toBe("number");
    });
});

// ─── Stock report ─────────────────────────────────────────────────────────────

describe("GET /api/reports/stock in depth", () => {
    // A product with `onHand` in stock and one posted invoice line of `units` on `date`
    async function productSoldOn(id: number, name: string, onHand: number, date: string, units = 1) {
        await query("INSERT INTO products (product_id, product_name, description) VALUES (?, ?, '')", [id, name]);
        await query("INSERT INTO stocks (product_id, quantity) VALUES (?, ?)", [id, onHand]);
        await query("INSERT INTO sales (sale_id, customer_id, customer_name, grand_total, sale_date) VALUES (?, 1, 'Kamal Stores', ?, ?)", [id + 100, units * 10, date]);
        await query("INSERT INTO sale_items (sale_id, product_id, product_name, quantity, selling_price, total) VALUES (?, ?, ?, ?, 10, ?)", [id + 100, id, name, units, units * 10]);
    }

    it("is for those who see reports", async () => {
        for (const [user, status] of [["admin", 200], ["owner", 200], ["manager", 200], ["staff", 403], [null, 401]] as const) {
            expect((await get(stockReport, "/api/reports/stock", { as: user })).status, String(user)).toBe(status);
        }
    });

    it("leaves voided invoices out of sales and the last sale date", async () => {
        await voidInvoice(1);
        expect(await reportRow(1)).toMatchObject({ on_hand: 110, sold_30d: 0, days_of_cover: null, last_sale: "2025-12-20", slow_moving: true });
    });

    it("counts sales from the first day of the 30-day window, but not the day before it", async () => {
        await query("INSERT INTO sales (sale_id, customer_id, customer_name, grand_total, sale_date) VALUES (7, 1, 'Kamal Stores', 1800, '2026-09-14'), (8, 1, 'Kamal Stores', 4500, '2026-09-13')");
        await query("INSERT INTO sale_items (sale_id, product_id, product_name, quantity, selling_price, total) VALUES (7, 4, 'Ice Cream Tub', 2, 900, 1800), (8, 4, 'Ice Cream Tub', 5, 900, 4500)");
        // Invoice #3 (2026-09-15) sold 3 already
        expect(await reportRow(4)).toMatchObject({ sold_30d: 5, last_sale: "2026-09-15" });
    });

    it("calls stock slow-moving from 60 days without a sale", async () => {
        await productSoldOn(7, "Kithul Jaggery", 10, "2026-08-15"); // 59 days ago
        await productSoldOn(8, "Treacle Bottle", 10, "2026-08-14"); // 60 days ago
        expect((await reportRow(7))?.slow_moving).toBe(false);
        expect((await reportRow(8))?.slow_moving).toBe(true);
    });

    it("rounds days of cover down and the daily rate to cents", async () => {
        // Ice Cream Tub: 3 sold in the window already, 4 more today → 7 sold, 16 left: 16 × 30 / 7 = 68.57
        expect((await sell([{ product_id: 4, product_name: "Ice Cream Tub", quantity: 4, selling_price: 900 }])).status).toBe(201);
        expect(await reportRow(4)).toMatchObject({ on_hand: 16, sold_30d: 7, avg_daily: 0.23, days_of_cover: 68 });
    });

    it("drops units taken back by a sale return from the units sold", async () => {
        await makeReturn({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1 });
        expect(await reportRow(1)).toMatchObject({ on_hand: 104, sold_30d: 6, days_of_cover: 520 });
    });

    it("shows a stock movement at once", async () => {
        const before = await report();
        expect(before.rows.find((r) => r.product_id === 3)?.status).toBe("low");
        await move({ product_id: 3, quantity: 10 });
        const after = await report();
        expect(after.rows.find((r) => r.product_id === 3)).toMatchObject({ on_hand: 15, status: "ok" });
        expect(after.totals.products_low).toBe(before.totals.products_low - 1);
    });

    it("hides inactive products with nothing in stock, but keeps inactive ones that still hold stock", async () => {
        await query("UPDATE products SET is_active = 0 WHERE product_id IN (4, 5, 6)");
        const ids = (await report()).rows.map((r) => r.product_id).sort();
        expect(ids).toEqual([1, 2, 3, 4]);
    });

    it("values negative stock (only reachable by hand in the database) at nothing", async () => {
        await query("UPDATE stocks SET quantity = -3 WHERE product_id = 6");
        await query("UPDATE products SET unit_cost = 10, unit_price = 20 WHERE product_id = 6");
        expect(await reportRow(6)).toMatchObject({ on_hand: -3, status: "out", stock_value: 0, retail_value: 0, slow_moving: false });
    });

    it("totals agree with the rows, and rows are ordered out, low, ok, then by days of cover and name", async () => {
        await query("UPDATE products SET unit_cost = 90, unit_price = 150 WHERE product_id = 1");
        await query("UPDATE products SET unit_cost = 45.55, unit_price = 80 WHERE product_id = 2");
        await query("UPDATE products SET unit_cost = 700 WHERE product_id = 4");
        await move({ product_id: 2, quantity: 0.25 });
        const { rows, totals } = await report();
        const sum = (pick: (r: ReportRow) => number | null) => Math.round(rows.reduce((s, r) => s + (pick(r) ?? 0), 0) * 100) / 100;
        expect(totals).toEqual({
            stock_value: sum((r) => r.stock_value),
            retail_value: sum((r) => r.retail_value),
            products_out: rows.filter((r) => r.status === "out").length,
            products_low: rows.filter((r) => r.status === "low").length,
            slow_moving: rows.filter((r) => r.slow_moving).length,
            missing_cost: rows.filter((r) => r.on_hand > 0 && r.unit_cost === null).length,
        });
        // 100 × 90 + 50.25 × 45.55 + 20 × 700
        expect(totals.stock_value).toBe(25288.89);
        const rank = { out: 0, low: 1, ok: 2 };
        for (let i = 1; i < rows.length; i++) {
            const [a, b] = [rows[i - 1], rows[i]];
            const order = rank[a.status] - rank[b.status] || (a.days_of_cover ?? Infinity) - (b.days_of_cover ?? Infinity) || a.product_name.localeCompare(b.product_name);
            expect(order, `${a.product_name} before ${b.product_name}`).toBeLessThanOrEqual(0);
        }
    });
});

// Kept last: a raw call proves the route itself (not only the helpers) refuses other methods' bodies the same way
describe("raw requests", () => {
    it("treats a JSON body sent without a content type the same as with one", async () => {
        const result = await call(moveStock, "/api/stock", { method: "POST", body: JSON.stringify({ product_id: 1, quantity: 1 }) });
        expect(result.status).toBe(200);
        expect(await stockOf(1)).toBe(101);
    });
});
