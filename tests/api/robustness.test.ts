// Robustness: input at the edges of what the API accepts. Amounts in fractions of a cent, values beyond the
// DOUBLE(10,2) columns (MariaDB in non-strict mode clips them silently), blank or oddly typed numbers and extreme
// paging must each be refused with a 400 or stored exactly as the rest of the data describes them
// (tests/helpers/invariants.ts). Tests named "KNOWN DEFECT" fail today; see the comment above each.
import { describe, expect, it } from "vitest";
import { GET as activity } from "@/app/api/activity/route";
import { PATCH as correctExpense } from "@/app/api/expenses/[id]/route";
import { GET as expenseList } from "@/app/api/expenses/list/route";
import { POST as saveExpense } from "@/app/api/expenses/save-expenses/route";
import { POST as saveReturn } from "@/app/api/expenses/save-return-expenses/route";
import { GET as returnsList } from "@/app/api/returns/route";
import { GET as invoices } from "@/app/api/sales/invoices/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { POST as countStock } from "@/app/api/stock/adjust/route";
import { POST as moveStock } from "@/app/api/stock/route";
import { get, patch, post, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline, type StockBaseline } from "../helpers/invariants";
import { query, stockOf } from "../helpers/test-db";

const TODAY = "2026-10-13";

// The request was either refused, or stored so that every rule about the data still holds
async function expectRefusedOrConsistent(result: CallResult, baseline: StockBaseline) {
    expect([200, 201, 400], JSON.stringify(result.body)).toContain(result.status);
    expect(await invariantViolations(baseline)).toEqual([]);
}

const sale = (quantity: number, price: number) => post(saveSale, "/api/sales/save-sales", {
    customer_name: "Kamal Stores", customer_id: 1, sale_date: TODAY,
    items: [{ product_name: "Watalappan", product_id: 1, quantity, selling_price: price }],
});

describe("amounts in fractions of a cent", () => {
    // Totals are computed from the amounts as sent, but the DOUBLE(10,2) columns then round the quantity and price
    // on their own, so the stored row no longer adds up:
    //   3 × 1.005 is stored as quantity 3, price 1.00, total 3.01   (app/services/insertSales.ts:70-72)
    //   1.005 × 100 is stored as quantity 1, price 100, total 100.50 (the customer is charged for 1.005 units)
    // Fix: round quantities and prices to cents before computing totals, or refuse more than two decimals.
    it.fails("KNOWN DEFECT: an invoice line priced at 1.005 is stored with total = quantity × price", async () => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await sale(3, 1.005), baseline);
    });

    it.fails("KNOWN DEFECT: an invoice line of 1.005 units is stored with total = quantity × price", async () => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await sale(1.005, 100), baseline);
    });

    // 3 × 1.005 is stored as quantity 3, amount 1.00, total 3.01 (app/services/insertExpenses.ts:35,47)
    it.fails("KNOWN DEFECT: an expense of 3 × 1.005 is stored with total = quantity × amount", async () => {
        const baseline = await stockBaseline();
        const result = await post(saveExpense, "/api/expenses/save-expenses", {
            expense_name: "Sugar", quantity: 3, per_expense_amount: 1.005, expense_date: TODAY,
        });
        await expectRefusedOrConsistent(result, baseline);
    });

    // Expense #3 (10 × Sugar at 250) corrected to 1.005 is stored as amount 1.00, total 10.05 (app/services/expenses.ts:88,109)
    it.fails("KNOWN DEFECT: correcting an expense's amount to 1.005 keeps total = quantity × amount", async () => {
        const baseline = await stockBaseline();
        const result = await patch(correctExpense, "/api/expenses/3", { per_expense_amount: 1.005 }, { params: { id: "3" } });
        await expectRefusedOrConsistent(result, baseline);
    });

    // Both the return and its expense are stored as 3 × 1.00 = 3.01 (app/services/returns.ts:116-118)
    it.fails("KNOWN DEFECT: a stock expense return of 3 × 1.005 is stored with total = quantity × price per unit", async () => {
        const baseline = await stockBaseline();
        const result = await post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "stock_expense_return", product_id: 2, product_name: "Yogurt", quantity: 3, per_unit_amount: 1.005, expense_date: TODAY,
        });
        await expectRefusedOrConsistent(result, baseline);
    });

    // 1.125 and 0.375 are exact in binary, so these test how the columns round an exact half cent
    it.each([1.125, 0.375])("a stock movement of %s units in and out moves the stock by exactly what the ledger records", async (quantity) => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await post(moveStock, "/api/stock", { product_id: 1, quantity, direction: "OUT", movement_type: "damaged" }), baseline);
        await expectRefusedOrConsistent(await post(moveStock, "/api/stock", { product_id: 2, quantity, direction: "IN", movement_type: "production" }), baseline);
    });

    it("removing 1.005 units takes from stock exactly what the ledger records", async () => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await post(moveStock, "/api/stock", { product_id: 1, quantity: 1.005, direction: "OUT", movement_type: "damaged" }), baseline);
    });

    // The stock row is updated in SQL (50 + 1.005 = 51.005, stored as 51.01) while the ledger row stores the binary
    // 1.005 (just below 1.005) as 1.00 (app/services/stockLedger.ts:63-65,76), so the ledger no longer explains the
    // level. Removing 1.005 happens to round the same way on both sides. Any stock-in path is affected, including
    // returns and voided sales. Fix: round the quantity to cents before applying it, or refuse more than two decimals.
    it.fails("KNOWN DEFECT: receiving 1.005 units raises the stock by exactly what the ledger records", async () => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await post(moveStock, "/api/stock", { product_id: 2, quantity: 1.005, direction: "IN", movement_type: "production" }), baseline);
    });

    it.each([1.125, 0.375])("an invoice line of %s units takes from stock exactly what the ledger records", async (quantity) => {
        const baseline = await stockBaseline();
        await sale(quantity, 100);
        const problems = (await invariantViolations(baseline)).filter((problem) => problem.startsWith("stock") || problem.startsWith("balance_after"));
        expect(problems).toEqual([]);
    });

    it("a stock count of 7.005 sets the stock to the cent and records the difference", async () => {
        const baseline = await stockBaseline();
        await expectRefusedOrConsistent(await post(countStock, "/api/stock/adjust", { product_id: 3, counted_quantity: 7.005 }), baseline);
    });
});

describe("amounts too large for the database columns", () => {
    // DOUBLE(10,2) holds at most 99,999,999.99 and the other write endpoints refuse amounts of AMOUNT_LIMIT (1e8) or
    // more, but stock movements and counts have no such check (app/services/stock.ts:77-83 and 150-153). MariaDB
    // clips the value: receiving 1e9 answers success with "quantity 99999999.99", and the ledger records
    // 99,999,999.99 received when the level only rose by 99,999,899.99, so stock and ledger disagree from then on.
    // (A strict-mode server would answer 500 instead.) Fix: refuse quantities, counts and resulting levels ≥ AMOUNT_LIMIT.
    it.fails("KNOWN DEFECT: receiving 1,000,000,000 units is refused instead of being clipped", async () => {
        const baseline = await stockBaseline();
        const result = await post(moveStock, "/api/stock", { product_id: 1, quantity: 1e9, direction: "IN", movement_type: "production" });
        expect(result.status).toBe(400);
        expect(await stockOf(1)).toBe(100);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it.fails("KNOWN DEFECT: receiving stock that would take the level past 99,999,999.99 is refused", async () => {
        const baseline = await stockBaseline();
        // Below AMOUNT_LIMIT on its own, but Watalappan already has 100
        const result = await post(moveStock, "/api/stock", { product_id: 1, quantity: 99_999_999, direction: "IN", movement_type: "production" });
        expect(result.status).toBe(400);
        expect(await stockOf(1)).toBe(100);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    // Answers success with "counted 1000000000" while the stock is clipped to 99,999,999.99
    it.fails("KNOWN DEFECT: a stock count of 1,000,000,000 is refused instead of being clipped", async () => {
        const baseline = await stockBaseline();
        const result = await post(countStock, "/api/stock/adjust", { product_id: 1, counted_quantity: 1e9 });
        expect(result.status).toBe(400);
        expect(await stockOf(1)).toBe(100);
        expect(await invariantViolations(baseline)).toEqual([]);
    });
});

describe("blank and oddly typed numbers", () => {
    it("a stock count of an empty string is refused", async () => {
        const result = await post(countStock, "/api/stock/adjust", { product_id: 3, counted_quantity: "" });
        expect(result.status).toBe(400);
        expect(await stockOf(3)).toBe(5);
    });

    // countStock refuses "" but then trusts Number(), which reads "   ", false and [] as 0 (app/services/stock.ts:150-153):
    // the count succeeds and the product's whole stock is written off ("Counted 0 (system had 5)").
    // Fix: accept only numbers and numeric strings (trimmed and non-empty).
    it.fails.each([
        ["spaces", "   "],
        ["false", false],
        ["an empty list", []],
    ])("KNOWN DEFECT: a stock count of %s is refused rather than setting the stock to 0", async (_label, counted) => {
        const result = await post(countStock, "/api/stock/adjust", { product_id: 3, counted_quantity: counted });
        expect(result.status).toBe(400);
        expect(await stockOf(3)).toBe(5);
        expect(await query("SELECT movement_id FROM stock_movements")).toEqual([]);
    });

    it('an expense with quantity "0" is refused', async () => {
        const result = await post(saveExpense, "/api/expenses/save-expenses", {
            expense_name: "Sugar", quantity: "0", per_expense_amount: 250, expense_date: TODAY,
        });
        expect(result.status).toBe(400);
        expect(result.body.message).toBe("Quantity must be greater than 0.");
    });

    // `data.quantity ? Number(data.quantity) : 1` turns the number 0 into 1, so the check after it never sees 0
    // (app/services/insertExpenses.ts:43). The expense is saved as 1 × 250. The expenses page never sends 0
    // (app/pages/expenses/page.tsx:267), so this is reachable through the API only.
    it.fails("KNOWN DEFECT: an expense with quantity 0 is refused rather than recorded as 1", async () => {
        const result = await post(saveExpense, "/api/expenses/save-expenses", {
            expense_name: "Sugar", quantity: 0, per_expense_amount: 250, expense_date: TODAY,
        });
        expect(result.status).toBe(400);
        expect(await query("SELECT expense_item_id FROM expenses WHERE expense_item_id > 5")).toEqual([]);
    });
});

describe("ids that are not whole numbers", () => {
    const LINE = { product_name: "Yogurt", quantity: 1, selling_price: 80 };
    const saleWith = (overrides: Record<string, unknown>) =>
        post(saveSale, "/api/sales/save-sales", { customer_name: "Sunil Mart", customer_id: 3, sale_date: TODAY, items: [LINE], ...overrides });

    it.each([
        ["customer_id 1.5", { customer_id: 1.5 }],
        ["customer_id 1e300", { customer_id: 1e300 }],
        ["product_id 2.5", { items: [{ ...LINE, product_id: 2.5 }] }],
        ["product_id 1e300", { items: [{ ...LINE, product_id: 1e300 }] }],
    ])("a sale with %s is refused as not found", async (_label, overrides) => {
        const result = await saleWith(overrides);
        expect(result.status).toBe(400);
        expect(result.body.message).toMatch(/not found/);
    });

    // insertSales.ts:68,80 accept an id when Number(id) > 0, which "Infinity" passes. mysql2 writes Infinity into
    // the SQL as a bare word, MariaDB answers "Unknown column 'Infinity'", and api-error.ts:56,74 reports that error
    // code as a missing migration: a 500 saying "The database is missing recent updates. Run the database
    // migration (app/run-migration.ts)". Fix: check these ids with positiveId() (app/lib/validation.ts:51).
    it.fails.each([
        ["customer_id", { customer_id: "Infinity" }],
        ["product_id", { items: [{ ...LINE, product_id: "Infinity" }] }],
    ])('KNOWN DEFECT: a sale with %s "Infinity" is refused with a 400', async (_field, overrides) => {
        const result = await saleWith(overrides);
        expect(result.status, JSON.stringify(result.body)).toBe(400);
        expect(await query("SELECT sale_id FROM sales WHERE sale_id > 6")).toEqual([]);
    });
});

describe("extreme paging", () => {
    const LISTS = [
        ["invoices", invoices, "/api/sales/invoices"],
        ["expense register", expenseList, "/api/expenses/list"],
        ["returns", returnsList, "/api/returns"],
        ["activity log", activity, "/api/activity"],
    ] as const;

    it.each(LISTS)("%s answers a page far past the end with an empty page", async (_name, handler, path) => {
        for (const page of ["100000", "4294967296", "9007199254740993"]) {
            const result = await get(handler, `${path}?page=${page}`);
            expect(result.status, `page=${page}`).toBe(200);
            expect(result.body.rows, `page=${page}`).toEqual([]);
        }
    });

    // pageParams accepts any whole number (app/lib/validation.ts:118-120). From page 1e20 the offset (page − 1) × 50
    // reaches 1e21, which JavaScript writes as "5e+21", and MariaDB rejects "OFFSET 5e+21" as a syntax error: 500.
    // Fix: cap the page (or require Number.isSafeInteger and an offset below that).
    it.fails.each(LISTS)("KNOWN DEFECT: %s answers page=1e20 with a 400 or an empty page, not a server error", async (_name, handler, path) => {
        const result = await get(handler, `${path}?page=1e20`);
        expect([200, 400], JSON.stringify(result.body)).toContain(result.status);
    });
});
