// Fuzz tests: every route handler is sent malformed and randomly generated input. Whatever arrives, the API must
// answer with a deliberate status (never a 5xx), explain refusals in its usual error shape without leaking
// internals, and leave the data consistent (tests/helpers/invariants.ts).
// Inputs are seeded: set TEST_SEED to try other inputs; failures print the request that caused them.
import { describe, expect, it } from "vitest";
import * as activity from "@/app/api/activity/route";
import * as customers from "@/app/api/customers/route";
import * as customer from "@/app/api/customers/[id]/route";
import * as customerPrices from "@/app/api/customers/[id]/prices/route";
import * as dashboard from "@/app/api/dashboard/summary/route";
import * as employees from "@/app/api/employees/route";
import * as employee from "@/app/api/employees/[id]/route";
import * as categories from "@/app/api/expense-categories/route";
import * as category from "@/app/api/expense-categories/[id]/route";
import * as expense from "@/app/api/expenses/[id]/route";
import * as expenseVoid from "@/app/api/expenses/[id]/void/route";
import * as dailyExpenses from "@/app/api/expenses/get-daily-expenses/route";
import * as monthlyExpenses from "@/app/api/expenses/get-monthly-expenses/route";
import * as weeklyExpenses from "@/app/api/expenses/get-weekly-expenses/route";
import * as expenseList from "@/app/api/expenses/list/route";
import * as saveExpense from "@/app/api/expenses/save-expenses/route";
import * as saveReturn from "@/app/api/expenses/save-return-expenses/route";
import * as products from "@/app/api/products/route";
import * as product from "@/app/api/products/[id]/route";
import * as customersReport from "@/app/api/reports/customers/route";
import * as expensesReport from "@/app/api/reports/expenses/route";
import * as overviewReport from "@/app/api/reports/overview/route";
import * as productsReport from "@/app/api/reports/products/route";
import * as stockReport from "@/app/api/reports/stock/route";
import * as returnsList from "@/app/api/returns/route";
import * as returnVoid from "@/app/api/returns/[id]/void/route";
import * as saleVoid from "@/app/api/sales/[id]/void/route";
import * as dailySales from "@/app/api/sales/get-daily-sales/route";
import * as itemsSummary from "@/app/api/sales/get-items-summary/route";
import * as monthlySales from "@/app/api/sales/get-monthly-sales/route";
import * as saleItems from "@/app/api/sales/get-sale-items/route";
import * as salesList from "@/app/api/sales/get-sales-list/route";
import * as weeklySales from "@/app/api/sales/get-weekly-sales/route";
import * as invoices from "@/app/api/sales/invoices/route";
import * as saveSale from "@/app/api/sales/save-sales/route";
import * as stock from "@/app/api/stock/route";
import * as stockAdjust from "@/app/api/stock/adjust/route";
import * as movements from "@/app/api/stock/movements/route";
import * as users from "@/app/api/users/route";
import * as user from "@/app/api/users/[id]/route";
import * as resetPassword from "@/app/api/users/[id]/reset-password/route";
import * as signOut from "@/app/api/users/[id]/sign-out/route";
import * as accountPassword from "@/app/api/account/password/route";
import { call, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { createRandom, type Random } from "../helpers/random";
import { query } from "../helpers/test-db";

type Handler = (request: Request, context: unknown) => Promise<Response>;
type Route = Record<string, unknown>;
const handler = (route: Route, method: string) => route[method] as Handler;

// Statuses the API answers on purpose; anything else (above all a 5xx) is a defect
const DELIBERATE = new Set([200, 201, 400, 404, 409]);
// Signs of a database error, stack trace or file path reaching the client. Case-sensitive on purpose: field names
// such as "reorder_level" must not look like a MySQL error code (ER_DUP_ENTRY).
const LEAKS = [
    /Failed query/i,                    // Drizzle's wrapper around a failed SQL statement
    /`[a-z_]+`/,                        // backtick-quoted identifiers, as in generated SQL
    /\bER_[A-Z_]{3,}\b/,                // MySQL / MariaDB error codes
    /sqlMessage|sqlState|\berrno\b/,    // mysql2 error properties
    /\bat .+\.(ts|js|mjs):\d+/,         // stack frames
    /node_modules|\b[A-Z]:\\{1,2}[A-Za-z]/, // file system paths
];

function problemWith(result: CallResult, request: string): string | null {
    if (!DELIBERATE.has(result.status)) return `${result.status} for ${request}: ${JSON.stringify(result.body).slice(0, 300)}`;
    const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
    const leak = LEAKS.find((pattern) => pattern.test(text));
    if (leak) return `leaked internals (${leak}) for ${request}: ${text.slice(0, 300)}`;
    if (result.status >= 400) {
        const message = typeof result.body === "object" && result.body ? (result.body.message ?? result.body.error) : null;
        if (typeof message !== "string" || !message.trim()) return `no error message for ${request}: ${text.slice(0, 200)}`;
    }
    return null;
}

// ─── Input generation ────────────────────────────────────────────────────────

// Inputs that trigger the defects pinned in robustness.test.ts are left out, so that any TEST_SEED reports only new
// problems: amounts in fractions of a cent (none below), stock quantities beyond the columns (see `pinned` on the
// stock endpoints) and page numbers from 1e20 (see the query strings below).
const NUMBERS = [0, -1, 1, 2, 3, 1.5, 0.01, 99_999_999.99, 1e8, 1e9, 1e300, -0.01, 2_147_483_648, 9_007_199_254_740_993];
const TEXTS = [
    "", " ", "   ", "0", "1", "-1", "abc", "1e3", "0x10", " 7 ", "NaN", "Infinity", "true", "null",
    "2026-10-13", "2026-10-01", "2026-02-30", "2026-13-01", "9999-12-31", "1000-01-01", "2030-01-01",
    "<script>alert(1)</script>", "' OR 1=1 --", "%", "_", "\\", "ශ්‍රී ලංකා", "😀".repeat(30), "a".repeat(256), "x".repeat(5000),
];
const SHAPES: unknown[] = [null, true, false, [], [1], {}, { a: 1 }];

const anyValue = (random: Random): unknown => {
    const kind = random.int(0, 2);
    return kind === 0 ? random.pick(NUMBERS) : kind === 1 ? random.pick(TEXTS) : random.pick(SHAPES);
};

// Mostly plausible values reach deep into the services; the rest exercise validation
const either = (random: Random, plausible: () => unknown) => () => (random.bool(0.65) ? plausible() : anyValue(random));

function makeFields(random: Random) {
    const one = <T,>(items: readonly T[]) => () => random.pick(items);
    return {
        productName: either(random, one(["Watalappan", "Yogurt", "Curd Pot", "Ice Cream Tub", "Pudding Cup", "Milk Toffee", "Ghost Product"])),
        productId: either(random, () => random.int(1, 7)),
        customerName: either(random, one(["Kamal Stores", "Nimal Bakery", "Sunil Mart", "Unknown Shop"])),
        customerId: either(random, () => random.int(1, 4)),
        date: either(random, one(["2026-10-13", "2026-10-12", "2026-10-01", "2026-09-15", "2026-10-14", "2025-12-31"])),
        quantity: either(random, one([1, 2, 3, 0.5, 4, 10, 25])),
        price: either(random, one([0, 10, 80, 150, 1200, 33.33, 0.01])),
        saleId: either(random, () => random.int(1, 9)),
        reason: either(random, one(["Entered twice", "Wrong customer", "x", "ok"])),
        category: either(random, one(["Electricity", "Transport", "Sugar", "Salary", "Return", "Unknown"])),
        employee: either(random, one(["Ruwan Perera", "Sanduni Silva", "Nobody"])),
        text: either(random, one(["New name", "Colombo", "0771234567", "Single"])),
        flag: either(random, one([true, false])),
        returnType: either(random, one(["stock_expense_return", "sale_reduction_return", "sale_reduction_expense_return"])),
        direction: either(random, one(["IN", "OUT", "in", "out"])),
        movementType: either(random, one(["production", "adjustment_in", "damaged", "internal_use", "adjustment_out", "sale"])),
        kind: either(random, one(["standard", "quantity", "salary", "return"])),
        role: either(random, one(["admin", "owner", "manager", "staff"])),
        username: either(random, () => `user${random.int(1, 50)}`),
    };
}

type Fields = ReturnType<typeof makeFields>;

// Near-valid bodies: a valid request, half the time with one field replaced or removed. Endpoints that need many
// fields to agree (an invoice, a return) rarely get a valid request by chance, so they mix these in.
function nearValid(random: Random, valid: Record<string, unknown>): Record<string, unknown> {
    if (random.bool(0.5)) return valid;
    const copy = { ...valid };
    const key = random.pick(Object.keys(copy));
    if (random.bool(0.3)) delete copy[key];
    else copy[key] = anyValue(random);
    return copy;
}

const CUSTOMERS = [[1, "Kamal Stores"], [2, "Nimal Bakery"], [3, "Sunil Mart"]] as const;
const IN_STOCK = [[1, "Watalappan"], [2, "Yogurt"], [3, "Curd Pot"], [4, "Ice Cream Tub"]] as const;
const RECENT = ["2026-10-13", "2026-10-12", "2026-10-01"];

function validSale(random: Random): Record<string, unknown> {
    const [customer_id, customer_name] = random.pick(CUSTOMERS);
    return {
        customer_id, customer_name, sale_date: random.pick(RECENT),
        items: Array.from({ length: random.int(1, 2) }, () => {
            const [product_id, product_name] = random.pick(IN_STOCK);
            return { product_id, product_name, quantity: random.pick([1, 2, 0.5]), selling_price: random.pick([80, 150, 1200, 33.33]) };
        }),
    };
}

// One of each kind of return, against the seeded invoices #1 (Watalappan, Yogurt) and #2 (Curd Pot)
function validReturn(random: Random): Record<string, unknown> {
    const kinds = [
        () => ({ return_type: "stock_expense_return", product_id: 2, product_name: "Yogurt", quantity: random.pick([1, 2, 0.5]), per_unit_amount: random.pick([80, 75.5]) }),
        () => ({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: random.pick([1, 2]), sale_per_unit_amount: 150, product_id: 1 }),
        () => ({ return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Yogurt", sale_quantity: 1, sale_per_unit_amount: random.pick([80, 60]), product_id: 2 }),
        () => ({ return_type: "sale_reduction_expense_return", sale_id: 2, sale_product_name: "Curd Pot", sale_quantity: 1, sale_per_unit_amount: 1200, expense_per_unit_amount: random.pick([500, 1200]) }),
    ];
    return { ...random.pick(kinds)(), expense_date: random.pick(RECENT) };
}

// Builds an object with each field present most of the time
function body(random: Random, spec: Record<string, () => unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, make] of Object.entries(spec)) if (random.bool(0.85)) result[key] = make();
    return result;
}

interface WriteEndpoint {
    name: string;
    handler: Handler;
    method: string;
    path: (random: Random) => { path: string; params: Record<string, string> };
    body: (random: Random, f: Fields) => unknown;
    // A valid body. Endpoints that need many fields to agree send a near-valid body (see nearValid) 40% of the time.
    valid?: (random: Random) => Record<string, unknown>;
    // Records the requests need, made before the random ones
    setup?: () => Promise<void>;
    // True for a body that would trigger a defect already pinned in robustness.test.ts; such bodies are not sent
    pinned?: (body: unknown) => boolean;
}

// Stock movements and counts accept quantities beyond the DOUBLE(10,2) columns (robustness.test.ts)
const beyondStockColumns = (field: string) => (payload: unknown) =>
    Number((payload as Record<string, unknown> | null)?.[field]) >= 1e7;

// A sale with customer_id or product_id "Infinity" answers 500 (robustness.test.ts)
const infiniteSaleId = (payload: unknown) => {
    const sale = payload as { customer_id?: unknown; items?: unknown } | null;
    const lines = Array.isArray(sale?.items) ? (sale.items as { product_id?: unknown }[]) : [];
    return [sale?.customer_id, ...lines.map((line) => line?.product_id)].some((id) => Number(id) === Infinity);
};

function validStockMovement(random: Random): Record<string, unknown> {
    const direction = random.pick(["IN", "OUT"]);
    return {
        product_id: random.int(1, 4), quantity: random.pick([1, 2, 0.5, 10]), direction,
        movement_type: random.pick(direction === "IN" ? ["production", "adjustment_in"] : ["damaged", "internal_use", "adjustment_out"]),
        movement_date: random.pick(RECENT),
    };
}

const validStockCount = (random: Random): Record<string, unknown> =>
    ({ product_id: random.int(1, 6), counted_quantity: random.pick([0, 3, 7.5, 120]), movement_date: random.pick(RECENT) });

const fixed = (path: string) => () => ({ path, params: {} });
const withId = (template: string, ids: (random: Random) => string) => (random: Random) => {
    const id = ids(random);
    return { path: template.replace(":id", encodeURIComponent(id)), params: { id } };
};
const someId = (max: number) => (random: Random) => (random.bool(0.85) ? String(random.int(1, max)) : String(random.pick(["0", "-1", "abc", "1.5", "1e3", " 2 ", "99999999999"])));
// Never the signed-in administrator (id 1): signing them out would end the test's own session
const otherUserId = (random: Random) => (random.bool(0.85) ? String(random.int(2, 6)) : random.pick(["0", "abc", "99"]));

const WRITES: WriteEndpoint[] = [
    {
        name: "record sale", handler: handler(saveSale, "POST"), method: "POST", path: fixed("/api/sales/save-sales"),
        body: (random, f) => ({
            ...body(random, { customer_name: f.customerName, customer_id: f.customerId, sale_date: f.date, grand_total: f.price }),
            items: random.bool(0.85)
                ? Array.from({ length: random.int(0, 3) }, () => body(random, { product_name: f.productName, product_id: f.productId, quantity: f.quantity, selling_price: f.price }))
                : anyValue(random),
        }),
        valid: validSale,
        pinned: infiniteSaleId,
    },
    {
        name: "record expense", handler: handler(saveExpense, "POST"), method: "POST", path: fixed("/api/expenses/save-expenses"),
        body: (random, f) => body(random, { expense_name: f.category, employee_name: f.employee, quantity: f.quantity, per_expense_amount: f.price, expense_date: f.date }),
    },
    {
        name: "process return", handler: handler(saveReturn, "POST"), method: "POST", path: fixed("/api/expenses/save-return-expenses"),
        valid: validReturn,
        body: (random, f) => body(random, {
            return_type: f.returnType, product_id: f.productId, product_name: f.productName, quantity: f.quantity, per_unit_amount: f.price,
            expense_date: f.date, sale_id: f.saleId, sale_product_name: f.productName, sale_quantity: f.quantity,
            sale_per_unit_amount: f.price, expense_per_unit_amount: f.price,
        }),
    },
    {
        name: "stock movement", handler: handler(stock, "POST"), method: "POST", path: fixed("/api/stock"),
        body: (random, f) => body(random, { product_id: f.productId, quantity: f.quantity, direction: f.direction, movement_type: f.movementType, note: f.text, movement_date: f.date }),
        valid: validStockMovement,
        pinned: beyondStockColumns("quantity"),
    },
    {
        name: "stock count", handler: handler(stockAdjust, "POST"), method: "POST", path: fixed("/api/stock/adjust"),
        body: (random, f) => body(random, { product_id: f.productId, counted_quantity: f.quantity, note: f.text, movement_date: f.date }),
        valid: validStockCount,
        pinned: beyondStockColumns("counted_quantity"),
    },
    {
        name: "void sale", handler: handler(saleVoid, "POST"), method: "POST", path: withId("/api/sales/:id/void", someId(9)),
        body: (random, f) => body(random, { reason: f.reason }),
    },
    {
        name: "void expense", handler: handler(expenseVoid, "POST"), method: "POST", path: withId("/api/expenses/:id/void", someId(8)),
        body: (random, f) => body(random, { reason: f.reason }),
    },
    {
        name: "void return", handler: handler(returnVoid, "POST"), method: "POST", path: withId("/api/returns/:id/void", someId(4)),
        body: (random, f) => body(random, { reason: f.reason }),
        // The seed has no returns: make one of each kind (#1-#3)
        setup: async () => {
            const returnsToMake = [
                { return_type: "stock_expense_return", product_id: 2, product_name: "Yogurt", quantity: 1, per_unit_amount: 80 },
                { return_type: "sale_reduction_return", sale_id: 1, sale_product_name: "Watalappan", sale_quantity: 1, sale_per_unit_amount: 150, product_id: 1 },
                { return_type: "sale_reduction_expense_return", sale_id: 2, sale_product_name: "Curd Pot", sale_quantity: 1, sale_per_unit_amount: 1200, expense_per_unit_amount: 500 },
            ];
            for (const made of returnsToMake) {
                const result = await call(handler(saveReturn, "POST"), "/api/expenses/save-return-expenses", {
                    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...made, expense_date: "2026-10-13" }),
                });
                expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);
            }
        },
    },
    {
        name: "correct expense", handler: handler(expense, "PATCH"), method: "PATCH", path: withId("/api/expenses/:id", someId(8)),
        body: (random, f) => body(random, { expense_name: f.category, employee_name: f.employee, quantity: f.quantity, per_expense_amount: f.price, expense_date: f.date }),
    },
    {
        name: "create product", handler: handler(products, "POST"), method: "POST", path: fixed("/api/products"),
        body: (random, f) => body(random, { product_name: either(random, () => `Product ${random.int(1, 30)}`), description: f.text, unit_price: f.price, unit_cost: f.price, reorder_level: f.quantity, opening_stock: f.quantity }),
    },
    {
        name: "update product", handler: handler(product, "PATCH"), method: "PATCH", path: withId("/api/products/:id", someId(7)),
        body: (random, f) => body(random, { product_name: f.productName, description: f.text, unit_price: f.price, unit_cost: f.price, reorder_level: f.quantity, is_active: f.flag }),
    },
    {
        name: "create customer", handler: handler(customers, "POST"), method: "POST", path: fixed("/api/customers"),
        body: (random, f) => body(random, { customer_name: either(random, () => `Shop ${random.int(1, 30)}`), phone: f.text, address: f.text }),
    },
    {
        name: "update customer", handler: handler(customer, "PATCH"), method: "PATCH", path: withId("/api/customers/:id", someId(4)),
        body: (random, f) => body(random, { customer_name: f.customerName, phone: f.text, address: f.text, is_active: f.flag }),
    },
    {
        name: "set customer price", handler: handler(customerPrices, "PUT"), method: "PUT", path: withId("/api/customers/:id/prices", someId(4)),
        body: (random, f) => body(random, { product_id: f.productId, selling_price: f.price }),
    },
    {
        name: "remove customer price", handler: handler(customerPrices, "DELETE"), method: "DELETE",
        path: (random) => {
            const id = someId(4)(random);
            const productId = random.bool(0.8) ? String(random.int(1, 7)) : String(random.pick(["", "abc", "0"]));
            return { path: `/api/customers/${encodeURIComponent(id)}/prices?product_id=${encodeURIComponent(productId)}`, params: { id } };
        },
        body: () => undefined,
    },
    {
        name: "create employee", handler: handler(employees, "POST"), method: "POST", path: fixed("/api/employees"),
        body: (random, f) => body(random, { employee_name: either(random, () => `Worker ${random.int(1, 30)}`), employee_address: f.text, employee_contact_no: f.text, maritial_status: f.text }),
    },
    {
        name: "update employee", handler: handler(employee, "PATCH"), method: "PATCH", path: withId("/api/employees/:id", someId(3)),
        body: (random, f) => body(random, { employee_name: f.employee, employee_address: f.text, employee_contact_no: f.text, maritial_status: f.text, is_active: f.flag }),
    },
    {
        name: "create category", handler: handler(categories, "POST"), method: "POST", path: fixed("/api/expense-categories"),
        body: (random, f) => body(random, { expense_name: either(random, () => `Category ${random.int(1, 30)}`), kind: f.kind }),
    },
    {
        name: "update category", handler: handler(category, "PATCH"), method: "PATCH", path: withId("/api/expense-categories/:id", someId(11)),
        body: (random, f) => body(random, { expense_name: f.category, kind: f.kind, is_active: f.flag }),
    },
    {
        name: "create user", handler: handler(users, "POST"), method: "POST", path: fixed("/api/users"),
        body: (random, f) => body(random, { username: f.username, name: f.text, email: either(random, () => `u${random.int(1, 9)}@example.com`), role: f.role }),
    },
    {
        name: "update user", handler: handler(user, "PATCH"), method: "PATCH", path: withId("/api/users/:id", otherUserId),
        body: (random, f) => body(random, { name: f.text, email: either(random, () => "someone@example.com"), role: f.role, is_active: f.flag }),
    },
    {
        name: "reset password", handler: handler(resetPassword, "POST"), method: "POST", path: withId("/api/users/:id/reset-password", otherUserId),
        body: () => ({}),
    },
    {
        name: "sign user out", handler: handler(signOut, "POST"), method: "POST", path: withId("/api/users/:id/sign-out", otherUserId),
        body: () => ({}),
    },
];

async function send(endpoint: WriteEndpoint, path: string, params: Record<string, string>, payload: unknown, raw = false) {
    const init: RequestInit = { method: endpoint.method };
    if (payload !== undefined) {
        init.headers = { "Content-Type": "application/json" };
        init.body = raw ? (payload as string) : JSON.stringify(payload);
    }
    return call(endpoint.handler, path, init, { params });
}

describe("malformed request bodies", () => {
    const random = createRandom();
    const BODIES = ["not json", "{", "", "[]", "[{}]", "null", "5", '"text"', "true"];
    // Resetting a password and signing a user out take no body, so they are not expected to read (or refuse) one
    const BODYLESS = new Set(["remove customer price", "reset password", "sign user out"]);
    const endpoints = [
        ...WRITES.filter((e) => !BODYLESS.has(e.name)),
        { name: "change own password", handler: handler(accountPassword, "POST"), method: "POST", path: fixed("/api/account/password"), body: () => ({}) },
    ];

    it.each(endpoints.map((e) => [e.name, e] as const))("%s refuses every malformed body with 400 and changes nothing", async (_name, endpoint) => {
        const before = await query("SELECT (SELECT COUNT(*) FROM sales) s, (SELECT COUNT(*) FROM expenses) e, (SELECT COUNT(*) FROM stock_movements) m, (SELECT COUNT(*) FROM products) p, (SELECT COUNT(*) FROM users) u, (SELECT SUM(quantity) FROM stocks) q");
        const problems: string[] = [];
        for (const raw of BODIES) {
            const { path, params } = endpoint.path(random);
            const result = await send(endpoint as WriteEndpoint, path, params, raw, true);
            if (result.status !== 400) problems.push(`${result.status} for ${JSON.stringify(raw)}`);
            const problem = problemWith(result, raw);
            if (problem) problems.push(problem);
        }
        expect(problems).toEqual([]);
        expect(await query("SELECT (SELECT COUNT(*) FROM sales) s, (SELECT COUNT(*) FROM expenses) e, (SELECT COUNT(*) FROM stock_movements) m, (SELECT COUNT(*) FROM products) p, (SELECT COUNT(*) FROM users) u, (SELECT SUM(quantity) FROM stocks) q")).toEqual(before);
    });
});

describe("random request bodies", () => {
    const REQUESTS = 60;

    // A sale-reduction return is priced by the client, not at the invoice line's price, so after returns (and their
    // voids) a line's total need not be its quantity × price
    const REPRICES_LINES = new Set(["process return", "void return"]);

    it.each(WRITES.map((e) => [e.name, e] as const))("%s answers deliberately and keeps the data consistent", async (name, endpoint) => {
        const random = createRandom();
        const fields = makeFields(random);
        const baseline = await stockBaseline();
        await endpoint.setup?.();
        const problems: string[] = [];
        const statuses = new Map<number, number>();
        for (let i = 0; i < REQUESTS; i++) {
            const { path, params } = endpoint.path(random);
            const payload = endpoint.valid && random.bool(0.4) ? nearValid(random, endpoint.valid(random)) : endpoint.body(random, fields);
            if (endpoint.pinned?.(payload)) continue;
            const result = await send(endpoint, path, params, payload);
            statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
            const problem = problemWith(result, `${endpoint.method} ${path} ${JSON.stringify(payload)?.slice(0, 300)}`);
            if (problem) problems.push(problem);
        }
        expect(problems, `seed ${random.seed}`).toEqual([]);
        expect(await invariantViolations(baseline, { lineTotals: !REPRICES_LINES.has(name) }), `seed ${random.seed}, ${name}`).toEqual([]);
        // The generator must reach past validation: some requests succeed and some are refused
        expect([...statuses.keys()].some((s) => s < 300), `${name}: no request succeeded (${JSON.stringify([...statuses])})`).toBe(true);
    });
});

describe("random query strings", () => {
    const READS: [string, Handler, string][] = [
        ["dashboard", handler(dashboard, "GET"), "/api/dashboard/summary"],
        ["activity log", handler(activity, "GET"), "/api/activity"],
        ["users", handler(users, "GET"), "/api/users"],
        ["products", handler(products, "GET"), "/api/products"],
        ["customers", handler(customers, "GET"), "/api/customers"],
        ["customer prices", handler(customerPrices, "GET"), "/api/customers/1/prices"],
        ["employees", handler(employees, "GET"), "/api/employees"],
        ["categories", handler(categories, "GET"), "/api/expense-categories"],
        ["invoices", handler(invoices, "GET"), "/api/sales/invoices"],
        ["daily sales", handler(dailySales, "GET"), "/api/sales/get-daily-sales"],
        ["weekly sales", handler(weeklySales, "GET"), "/api/sales/get-weekly-sales"],
        ["monthly sales", handler(monthlySales, "GET"), "/api/sales/get-monthly-sales"],
        ["items summary", handler(itemsSummary, "GET"), "/api/sales/get-items-summary"],
        ["sale items", handler(saleItems, "GET"), "/api/sales/get-sale-items"],
        ["sales list", handler(salesList, "GET"), "/api/sales/get-sales-list"],
        ["daily expenses", handler(dailyExpenses, "GET"), "/api/expenses/get-daily-expenses"],
        ["weekly expenses", handler(weeklyExpenses, "GET"), "/api/expenses/get-weekly-expenses"],
        ["monthly expenses", handler(monthlyExpenses, "GET"), "/api/expenses/get-monthly-expenses"],
        ["expense register", handler(expenseList, "GET"), "/api/expenses/list"],
        ["returns", handler(returnsList, "GET"), "/api/returns"],
        ["stock", handler(stock, "GET"), "/api/stock"],
        ["stock ledger", handler(movements, "GET"), "/api/stock/movements"],
        ["overview report", handler(overviewReport, "GET"), "/api/reports/overview"],
        ["products report", handler(productsReport, "GET"), "/api/reports/products"],
        ["customers report", handler(customersReport, "GET"), "/api/reports/customers"],
        ["expenses report", handler(expensesReport, "GET"), "/api/reports/expenses"],
        ["stock report", handler(stockReport, "GET"), "/api/reports/stock"],
    ];
    const NAMES = [
        "from", "to", "page", "page_size", "year", "month", "status", "q", "customer_id", "product_id", "direction", "limit",
        "type", "category", "action", "user_id", "format", "entity_type", "entity_id", "attention", "include_users",
        "include_inactive", "with_activity", "period", "years", "timeframe", "startDate", "endDate", "sale_id", "date",
    ];
    const PLAUSIBLE = [
        "2026-10-01", "2026-10-13", "2026-10-31", "2025-01-01", "1", "2", "10", "50", "200", "2026", "10", "posted", "void", "all",
        "IN", "OUT", "csv", "day", "week", "month", "year", "multi", "custom", "daily", "monthly", "Electricity", "sale",
        "stock_expense_return", "Kamal",
    ];
    const EXTREME = ["0", "-1", "1.5", "abc", "", "1e3", "1e300", "9007199254740993", "2026-02-30", "1000-01-01", "9999-12-31", "toString", "__proto__", "%", "'", "x".repeat(2000)];

    it.each(READS)("%s never fails with a server error", async (_name, read, basePath) => {
        const random = createRandom();
        const problems: string[] = [];
        for (let i = 0; i < 50; i++) {
            const params = new URLSearchParams();
            for (let n = random.int(0, 4); n > 0; n--) params.set(random.pick(NAMES), random.pick(random.bool(0.6) ? PLAUSIBLE : EXTREME));
            // Page numbers from 1e20 answer 500, a defect pinned in robustness.test.ts
            if (Number(params.get("page")) >= 1e20) params.delete("page");
            const path = `${basePath}${params.size ? `?${params}` : ""}`;
            const result = await call(read, path, {}, { params: basePath.includes("/customers/1/") ? { id: "1" } : {} });
            const problem = problemWith(result, `GET ${path}`);
            if (problem) problems.push(problem);
        }
        expect(problems, `seed ${random.seed}`).toEqual([]);
    });
});
