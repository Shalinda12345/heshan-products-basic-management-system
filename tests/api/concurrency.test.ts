// Concurrency: requests that arrive at the same moment must leave the data as if they had run one after another,
// and each must still get a deliberate answer (never a 5xx). Requests are fired together over pooled connections
// opened in advance, so they really overlap in the database.
import { beforeEach, describe, expect, it } from "vitest";
import * as categories from "@/app/api/expense-categories/route";
import * as customerPrices from "@/app/api/customers/[id]/prices/route";
import * as customers from "@/app/api/customers/route";
import * as employees from "@/app/api/employees/route";
import { POST as voidExpense } from "@/app/api/expenses/[id]/void/route";
import { POST as saveReturn } from "@/app/api/expenses/save-return-expenses/route";
import * as products from "@/app/api/products/route";
import { POST as voidReturn } from "@/app/api/returns/[id]/void/route";
import { POST as voidSale } from "@/app/api/sales/[id]/void/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { POST as countStock } from "@/app/api/stock/adjust/route";
import * as stock from "@/app/api/stock/route";
import * as users from "@/app/api/users/route";
import { call, post, warmUpConnections, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { query, stockOf } from "../helpers/test-db";

const TODAY = "2026-10-13";
const together = <T,>(count: number, make: (i: number) => Promise<T>) => Promise.all(Array.from({ length: count }, (_, i) => make(i)));
const ok = (results: CallResult[]) => results.filter((r) => r.status < 300);
const describeAll = (results: CallResult[]) => JSON.stringify(results.map((r) => [r.status, r.body?.message ?? r.body?.error]));

const sale = (items: { product_id: number; product_name: string; quantity: number; selling_price: number }[]) =>
    post(saveSale, "/api/sales/save-sales", { customer_name: "Kamal Stores", customer_id: 1, sale_date: TODAY, items });
const voidOf = (handler: typeof voidSale, path: string, id: number) =>
    post(handler, `${path}/${id}/void`, { reason: "Entered twice" }, { params: { id: String(id) } });

beforeEach(async () => {
    await warmUpConnections(stock.GET, "/api/stock", 10);
});

describe("voiding the same record twice at once", () => {
    it("an invoice is voided once, and its stock put back once", async () => {
        const baseline = await stockBaseline();
        const results = await together(4, () => voidOf(voidSale, "/api/sales", 1));
        expect(ok(results), describeAll(results)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409), describeAll(results)).toHaveLength(3);
        // Invoice #1 sold 10 Watalappan and 5 Yogurt
        expect([await stockOf(1), await stockOf(2)]).toEqual([110, 55]);
        expect(await query("SELECT COUNT(*) n FROM activity_log WHERE action = 'sale.void'")).toEqual([{ n: 1 }]);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("an expense is voided once", async () => {
        const results = await together(4, () => voidOf(voidExpense, "/api/expenses", 1));
        expect(ok(results), describeAll(results)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409), describeAll(results)).toHaveLength(3);
        expect(await query("SELECT COUNT(*) n FROM activity_log WHERE action = 'expense.void'")).toEqual([{ n: 1 }]);
    });

    it("a return is voided once, and its stock put back once", async () => {
        const baseline = await stockBaseline();
        const made = await post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "stock_expense_return", product_id: 2, product_name: "Yogurt", quantity: 3, per_unit_amount: 80, expense_date: TODAY,
        });
        expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
        expect(await stockOf(2)).toBe(47);

        const results = await together(4, () => voidOf(voidReturn, "/api/returns", 1));
        expect(ok(results), describeAll(results)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409), describeAll(results)).toHaveLength(3);
        expect(await stockOf(2)).toBe(50);
        expect(await query("SELECT COUNT(*) n FROM activity_log WHERE action = 'return.void'")).toEqual([{ n: 1 }]);
        expect(await invariantViolations(baseline)).toEqual([]);
    });
});

describe("competing for the same stock", () => {
    it("simultaneous invoices never sell more than is in stock", async () => {
        const baseline = await stockBaseline();
        // Curd Pot has 5: two invoices of 2 fit, the other three must be refused
        const results = await together(5, () => sale([{ product_id: 3, product_name: "Curd Pot", quantity: 2, selling_price: 1200 }]));
        expect(ok(results), describeAll(results)).toHaveLength(2);
        expect(results.filter((r) => r.status === 400), describeAll(results)).toHaveLength(3);
        expect(await stockOf(3)).toBe(1);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("simultaneous stock removals never take stock below zero", async () => {
        const baseline = await stockBaseline();
        const results = await together(5, () => post(stock.POST, "/api/stock", { product_id: 3, quantity: 2, direction: "OUT", movement_type: "damaged" }));
        expect(ok(results), describeAll(results)).toHaveLength(2);
        expect(await stockOf(3)).toBe(1);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("simultaneous returns never return more than the invoice line sold", async () => {
        const baseline = await stockBaseline();
        // Invoice #1 sold 10 Watalappan: two returns of 4 fit, the third and fourth must be refused
        const results = await together(4, () => post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1, expense_date: TODAY,
        }));
        expect(ok(results), describeAll(results)).toHaveLength(2);
        expect(await query("SELECT quantity, total FROM sale_items WHERE sale_id = 1 AND product_id = 1")).toEqual([{ quantity: 2, total: 300 }]);
        expect(await stockOf(1)).toBe(108);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("first stock-ins for a product with no stock row all count", async () => {
        const baseline = await stockBaseline();
        // Pudding Cup (product 5) has never had stock
        const results = await together(4, () => post(stock.POST, "/api/stock", { product_id: 5, quantity: 10, direction: "IN", movement_type: "production" }));
        expect(ok(results), describeAll(results)).toHaveLength(4);
        expect(await stockOf(5)).toBe(40);
        expect(await query("SELECT COUNT(*) n FROM stocks WHERE product_id = 5")).toEqual([{ n: 1 }]);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("a stock count and an invoice at the same moment leave stock and ledger agreeing", async () => {
        const baseline = await stockBaseline();
        const [count, sold] = await Promise.all([
            post(countStock, "/api/stock/adjust", { product_id: 1, counted_quantity: 50 }),
            sale([{ product_id: 1, product_name: "Watalappan", quantity: 5, selling_price: 150 }]),
        ]);
        expect([count.status, sold.status].every((s) => s < 300), describeAll([count, sold])).toBe(true);
        // Whichever ran second sees the other's result: counted then sold (45), or sold then counted (50)
        expect([45, 50]).toContain(await stockOf(1));
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("voiding a return that put stock back, while that stock is taken out, never takes stock below zero", async () => {
        const baseline = await stockBaseline();
        const made = await post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 4, sale_per_unit_amount: 150, product_id: 1, expense_date: TODAY,
        });
        expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
        // Leave exactly the 4 the return put back: the void and the removal can't both happen
        expect((await post(countStock, "/api/stock/adjust", { product_id: 1, counted_quantity: 4 })).status).toBe(200);

        const results = await Promise.all([
            voidOf(voidReturn, "/api/returns", 1),
            post(stock.POST, "/api/stock", { product_id: 1, quantity: 4, direction: "OUT", movement_type: "damaged" }),
        ]);
        expect(ok(results), describeAll(results)).toHaveLength(1);
        expect(results.every((r) => r.status < 500), describeAll(results)).toBe(true);
        expect(await stockOf(1)).toBe(0);
        expect(await invariantViolations(baseline)).toEqual([]);
    });
});

describe("invoices listing the same products in opposite orders", () => {
    // Each invoice locks its products' stock rows one line at a time, in the order the lines were entered
    // (app/services/insertSales.ts:124-138, stockLedger.ts:41). Two invoices with the same products in opposite
    // orders each hold a row the other needs: MariaDB ends one with ER_LOCK_DEADLOCK, nothing retries it, and the
    // user gets a 500 "A database error occurred". One invoice of the pair failed in every round, on every run.
    // Fix: lock the stock rows in product_id order before deducting (or retry the transaction on a deadlock).
    it.fails("KNOWN DEFECT: all go through without a server error", async () => {
        const baseline = await stockBaseline();
        const lines = [
            { product_id: 1, product_name: "Watalappan", quantity: 1, selling_price: 150 },
            { product_id: 2, product_name: "Yogurt", quantity: 1, selling_price: 80 },
            { product_id: 4, product_name: "Ice Cream Tub", quantity: 1, selling_price: 900 },
        ];
        const results: CallResult[] = [];
        for (let round = 0; round < 6; round++) {
            results.push(...await Promise.all([sale(lines), sale([...lines].reverse())]));
        }
        expect(results.filter((r) => r.status >= 500), describeAll(results)).toEqual([]);
        expect(ok(results), describeAll(results)).toHaveLength(12);
        expect([await stockOf(1), await stockOf(2), await stockOf(4)]).toEqual([88, 38, 8]);
        expect(await invariantViolations(baseline)).toEqual([]);
    });
});

describe("creating the same thing twice at once", () => {
    const createdOnce = async (handler: Parameters<typeof post>[0], path: string, body: Record<string, unknown>, count: string) => {
        const results = await together(4, () => post(handler, path, body));
        expect(results.filter((r) => r.status >= 500), describeAll(results)).toEqual([]);
        expect(ok(results), describeAll(results)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409), describeAll(results)).toHaveLength(3);
        expect(await query(count)).toEqual([{ n: 1 }]);
    };

    it("a name that is already taken is refused (409)", async () => {
        const first = await post(products.POST, "/api/products", { product_name: "Kiri Toffee" });
        expect(first.status).toBe(201);
        expect((await post(products.POST, "/api/products", { product_name: "Kiri Toffee" })).status).toBe(409);
    });

    // Names have no unique index (app/db/schema.ts) and assertNameFree is a plain SELECT (products.ts:72-77,
    // customers.ts:80-86, expenseCategories.ts:44-49, employees.ts:60-65). Under REPEATABLE READ each of four
    // simultaneous requests sees the name free, and all four insert: four identical records, every run.
    // Fix: a unique index on each name column, with ER_DUP_ENTRY answered as 409.
    it.fails.each([
        ["product", products.POST, "/api/products", { product_name: "Kiri Toffee" }, "SELECT COUNT(*) n FROM products WHERE product_name = 'Kiri Toffee'"],
        ["customer", customers.POST, "/api/customers", { customer_name: "Lanka Stores" }, "SELECT COUNT(*) n FROM customers WHERE customer_name = 'Lanka Stores'"],
        ["expense category", categories.POST, "/api/expense-categories", { expense_name: "Gas", kind: "standard" }, "SELECT COUNT(*) n FROM expenses_list WHERE expense_name = 'Gas'"],
        ["employee", employees.POST, "/api/employees", { employee_name: "Kasun Fernando" }, "SELECT COUNT(*) n FROM employees WHERE employee_name = 'Kasun Fernando'"],
    ] as const)("KNOWN DEFECT: a %s is created once; the other requests are told the name is taken (409)", (_what, handler, path, body, count) =>
        createdOnce(handler, path, body, count));

    // The unique index users_username_unique does stop duplicate users, but createUser checks the name outside its
    // transaction and then spends ~100 ms hashing (app/services/users.ts:218-225), so the losers reach the index and
    // their ER_DUP_ENTRY is answered as a 500 "A database error occurred" instead of "already taken".
    // Fix: answer ER_DUP_ENTRY on that index with the 409 message.
    it.fails("KNOWN DEFECT: a user is created once; the other requests are told the username is taken (409)", () =>
        createdOnce(users.POST, "/api/users", { username: "cashier2", name: "Second Cashier", role: "staff" }, "SELECT COUNT(*) n FROM users WHERE username = 'cashier2'"));

    // setCustomerPrice reads, then inserts when there is no price yet (app/services/customerPrices.ts:42-53). Requests
    // that arrive together all insert; the unique index customer_product_unique refuses all but one with
    // ER_DUP_ENTRY, answered as a 500. Fix: INSERT ... ON DUPLICATE KEY UPDATE.
    it.fails("KNOWN DEFECT: setting a customer's special price several times at once keeps one price, without a server error", async () => {
        const results = await together(4, (i) => call(customerPrices.PUT, "/api/customers/1/prices", {
            method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product_id: 2, selling_price: 70 + i }),
        }, { params: { id: "1" } }));
        expect(results.filter((r) => r.status >= 500), describeAll(results)).toEqual([]);
        const rows = await query<{ selling_price: number }>("SELECT selling_price FROM customer_product_prices WHERE customer_id = 1 AND product_id = 2");
        expect(rows).toHaveLength(1);
        expect([70, 71, 72, 73]).toContain(Number(rows[0].selling_price));
    });
});
