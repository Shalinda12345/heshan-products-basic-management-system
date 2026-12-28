// Model-based integrity test: long random sequences of business operations, each one predicted by a small
// independent model of the shop (stock levels, invoices, expenses, returns) before it is sent. The API must agree
// with the model on what succeeds and what is refused, the database must match the model, every rule in
// tests/helpers/invariants.ts must hold throughout, and every report must show the model's totals.
// Seeded: set TEST_SEED to explore other sequences; failures name the seed, the step and the steps before it.
//
// Amounts are chosen so that every quantity × price is a whole number of cents (rounding of fractions of a cent
// is covered by robustness.test.ts).
import { describe, expect, it } from "vitest";
import { GET as dashboard } from "@/app/api/dashboard/summary/route";
import { PATCH as correctExpense } from "@/app/api/expenses/[id]/route";
import { POST as voidExpense } from "@/app/api/expenses/[id]/void/route";
import { GET as expenseList } from "@/app/api/expenses/list/route";
import { POST as saveExpense } from "@/app/api/expenses/save-expenses/route";
import { POST as saveReturn } from "@/app/api/expenses/save-return-expenses/route";
import { GET as customersReport } from "@/app/api/reports/customers/route";
import { GET as expensesReport } from "@/app/api/reports/expenses/route";
import { GET as overviewReport } from "@/app/api/reports/overview/route";
import { GET as productsReport } from "@/app/api/reports/products/route";
import { GET as stockReport } from "@/app/api/reports/stock/route";
import { POST as voidReturn } from "@/app/api/returns/[id]/void/route";
import { POST as voidSale } from "@/app/api/sales/[id]/void/route";
import { GET as invoices } from "@/app/api/sales/invoices/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { POST as countStock } from "@/app/api/stock/adjust/route";
import { POST as moveStock } from "@/app/api/stock/route";
import { get, patch, post, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { createRandom, seedFromEnv, type Random } from "../helpers/random";
import { query } from "../helpers/test-db";

// ─── The model ───────────────────────────────────────────────────────────────

type Status = "posted" | "void";
interface Line { productId: number; name: string; qty: number; price: number; total: number }
interface Sale { date: string; status: Status; lines: Line[]; grand: number }
interface Expense { date: string; status: Status; qty: number; rate: number; total: number; fromReturn: boolean }
interface Return {
    type: "stock_expense_return" | "sale_reduction_return" | "sale_reduction_expense_return";
    status: Status; date: string; saleId: number | null; productId: number | null; productName: string; qty: number; total: number; expenseId: number | null;
}
interface Shop {
    stock: Map<number, number>; // product id → level; no entry means the product has no stock row
    sales: Map<number, Sale>;
    expenses: Map<number, Expense>;
    returns: Map<number, Return>;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const near = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) < 0.005;

// The model starts from the seeded data
async function loadShop(): Promise<Shop> {
    const shop: Shop = { stock: new Map(), sales: new Map(), expenses: new Map(), returns: new Map() };
    for (const r of await query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks")) {
        shop.stock.set(Number(r.product_id), Number(r.quantity));
    }
    for (const s of await query<{ sale_id: number; d: string; status: Status; grand_total: number }>(
        "SELECT sale_id, DATE_FORMAT(sale_date, '%Y-%m-%d') d, status, grand_total FROM sales")) {
        shop.sales.set(Number(s.sale_id), { date: s.d, status: s.status, lines: [], grand: Number(s.grand_total) });
    }
    for (const l of await query<{ sale_id: number; product_id: number; product_name: string; quantity: number; selling_price: number; total: number }>(
        "SELECT sale_id, product_id, product_name, quantity, selling_price, total FROM sale_items ORDER BY sale_detail_id")) {
        shop.sales.get(Number(l.sale_id))!.lines.push({
            productId: Number(l.product_id), name: l.product_name, qty: Number(l.quantity), price: Number(l.selling_price), total: Number(l.total),
        });
    }
    for (const e of await query<{ expense_item_id: number; d: string; status: Status; quantity: number | null; per_expense_amount: number; total: number }>(
        "SELECT expense_item_id, DATE_FORMAT(expense_date, '%Y-%m-%d') d, status, quantity, per_expense_amount, total FROM expenses")) {
        shop.expenses.set(Number(e.expense_item_id), {
            date: e.d, status: e.status, qty: e.quantity === null ? 1 : Number(e.quantity), rate: Number(e.per_expense_amount), total: Number(e.total), fromReturn: false,
        });
    }
    return shop;
}

// ─── Operations: each predicts its own outcome ───────────────────────────────

type Outcome = "ok" | 400 | 409;
interface Op {
    label: string;
    expected: Outcome;
    send: () => Promise<CallResult>;
    // Brings the model up to date after the API accepted the operation
    apply?: (result: CallResult) => void;
}

const PRODUCTS = [[1, "Watalappan"], [2, "Yogurt"], [3, "Curd Pot"], [4, "Ice Cream Tub"], [5, "Pudding Cup"], [6, "Milk Toffee"]] as const;
const DATES = ["2026-10-13", "2026-10-12", "2026-10-01", "2026-09-30", "2026-09-15"];
const REASON = { reason: "Model-based test" };
const voidCall = (handler: typeof voidSale, path: string, id: number) => post(handler, `${path}/${id}/void`, REASON, { params: { id: String(id) } });

function sell(random: Random, shop: Shop): Op {
    const pool = [...PRODUCTS];
    const lines = Array.from({ length: random.int(1, 2) }, () => pool.splice(random.int(0, pool.length - 1), 1)[0])
        .map(([id, name]) => ({ product_id: id, product_name: name, quantity: random.pick([1, 2, 3, 0.5]), selling_price: random.pick([80, 150, 1200, 45.5, 99.9]) }));
    const date = random.pick(DATES);
    const fits = lines.every((l) => shop.stock.has(l.product_id) && shop.stock.get(l.product_id)! >= l.quantity);
    return {
        label: `sell ${lines.map((l) => `${l.quantity} × ${l.product_name} @ ${l.selling_price}`).join(", ")} on ${date}`,
        expected: fits ? "ok" : 400,
        send: () => post(saveSale, "/api/sales/save-sales", { customer_name: "Kamal Stores", customer_id: 1, sale_date: date, items: lines }),
        apply: (result) => {
            const modelLines = lines.map((l) => ({ productId: l.product_id, name: l.product_name, qty: l.quantity, price: l.selling_price, total: cents(l.quantity * l.selling_price) }));
            for (const l of modelLines) shop.stock.set(l.productId, shop.stock.get(l.productId)! - l.qty);
            shop.sales.set(Number(result.body.sale_id), { date, status: "posted", lines: modelLines, grand: cents(modelLines.reduce((sum, l) => sum + l.total, 0)) });
        },
    };
}

function voidAnInvoice(random: Random, shop: Shop): Op {
    const id = random.pick([...shop.sales.keys()]);
    const sale = shop.sales.get(id)!;
    return {
        label: `void invoice #${id}`,
        expected: sale.status === "void" ? 409 : "ok",
        send: () => voidCall(voidSale, "/api/sales", id),
        apply: () => {
            for (const l of sale.lines) if (l.qty > 0) shop.stock.set(l.productId, (shop.stock.get(l.productId) ?? 0) + l.qty);
            sale.status = "void";
        },
    };
}

function stockIn(random: Random, shop: Shop): Op {
    const [id, name] = random.pick(PRODUCTS);
    const quantity = random.pick([1, 5, 10, 2.5]);
    return {
        label: `receive ${quantity} × ${name}`,
        expected: "ok",
        send: () => post(moveStock, "/api/stock", { product_id: id, quantity, direction: "IN", movement_type: "production" }),
        apply: () => shop.stock.set(id, (shop.stock.get(id) ?? 0) + quantity),
    };
}

function stockOut(random: Random, shop: Shop): Op {
    const [id, name] = random.pick(PRODUCTS);
    const quantity = random.pick([1, 2, 5]);
    return {
        label: `write off ${quantity} × ${name}`,
        expected: shop.stock.has(id) && shop.stock.get(id)! >= quantity ? "ok" : 400,
        send: () => post(moveStock, "/api/stock", { product_id: id, quantity, direction: "OUT", movement_type: "damaged" }),
        apply: () => shop.stock.set(id, shop.stock.get(id)! - quantity),
    };
}

function count(random: Random, shop: Shop): Op {
    const [id, name] = random.pick(PRODUCTS);
    const counted = random.pick([0, 3, 12, 40, 7.5]);
    return {
        label: `count ${name} as ${counted}`,
        expected: "ok",
        send: () => post(countStock, "/api/stock/adjust", { product_id: id, counted_quantity: counted }),
        // Nothing changes (and no stock row is made) when the count matches the system
        apply: () => { if (counted !== (shop.stock.get(id) ?? 0)) shop.stock.set(id, counted); },
    };
}

function spend(random: Random, shop: Shop): Op {
    const [name, kind] = random.pick([["Electricity", "standard"], ["Transport", "standard"], ["Sugar", "quantity"]] as const);
    const quantity = kind === "quantity" ? random.pick([1, 2, 3]) : 1;
    const amount = random.pick([100, 250.5, 1200, 33.33]);
    const date = random.pick(DATES);
    return {
        label: `expense ${quantity} × ${name} @ ${amount} on ${date}`,
        expected: "ok",
        send: () => post(saveExpense, "/api/expenses/save-expenses", { expense_name: name, quantity, per_expense_amount: amount, expense_date: date }),
        apply: (result) => shop.expenses.set(Number(result.body.expense_item_id), { date, status: "posted", qty: quantity, rate: amount, total: cents(quantity * amount), fromReturn: false }),
    };
}

// Voided expenses and those a return created can't be changed (409)
const lockedExpense = (e: Expense) => e.status === "void" || e.fromReturn;

function correct(random: Random, shop: Shop): Op {
    const id = random.pick([...shop.expenses.keys()]);
    const expense = shop.expenses.get(id)!;
    const rate = random.pick([100, 333.33, 999]);
    return {
        label: `correct expense #${id} to ${rate} each`,
        expected: lockedExpense(expense) ? 409 : "ok",
        send: () => patch(correctExpense, `/api/expenses/${id}`, { per_expense_amount: rate }, { params: { id: String(id) } }),
        apply: () => { expense.rate = rate; expense.total = cents(expense.qty * rate); },
    };
}

function voidAnExpense(random: Random, shop: Shop): Op {
    const id = random.pick([...shop.expenses.keys()]);
    const expense = shop.expenses.get(id)!;
    return {
        label: `void expense #${id}`,
        expected: lockedExpense(expense) ? 409 : "ok",
        send: () => voidCall(voidExpense, "/api/expenses", id),
        apply: () => { expense.status = "void"; },
    };
}

// A return taken off an invoice line, at the line's price
function returnFromInvoice(random: Random, shop: Shop, type: "sale_reduction_return" | "sale_reduction_expense_return"): Op {
    const saleId = random.pick([...shop.sales.keys()]);
    const sale = shop.sales.get(saleId)!;
    const line = random.pick(sale.lines);
    const qty = random.pick([1, 2, 0.5]);
    const total = cents(qty * line.price);
    const rate = random.pick([500, 75, 45.5]);
    const date = random.pick(DATES);
    const refused = sale.status === "void" || qty > line.qty || total > line.total
        || (type === "sale_reduction_return" && !shop.stock.has(line.productId));
    return {
        label: `${type} of ${qty} × ${line.name} from invoice #${saleId}${type === "sale_reduction_expense_return" ? `, written off at ${rate}` : ""}`,
        expected: refused ? 400 : "ok",
        send: () => post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: type, sale_id: saleId, sale_product_name: line.name, sale_quantity: qty, sale_per_unit_amount: line.price, expense_date: date,
            ...(type === "sale_reduction_return" ? { product_id: line.productId } : { expense_per_unit_amount: rate }),
        }),
        apply: (result) => {
            line.qty = Math.max(0, line.qty - qty);
            line.total = Math.max(0, cents(line.total - total));
            sale.grand = Math.max(0, cents(sale.grand - total));
            let expenseId: number | null = null;
            if (type === "sale_reduction_return") {
                shop.stock.set(line.productId, shop.stock.get(line.productId)! + qty);
            } else {
                expenseId = Number(result.body.expense_item_id);
                shop.expenses.set(expenseId, { date, status: "posted", qty, rate, total: cents(qty * rate), fromReturn: true });
            }
            shop.returns.set(Number(result.body.return_id), {
                type, status: "posted", date, saleId, productId: type === "sale_reduction_return" ? line.productId : null, productName: line.name, qty, total, expenseId,
            });
        },
    };
}

function writeOffReturn(random: Random, shop: Shop): Op {
    const [id, name] = random.pick(PRODUCTS.slice(0, 4));
    const qty = random.pick([1, 2]);
    const rate = random.pick([80, 45.5]);
    const date = random.pick(DATES);
    return {
        label: `stock_expense_return of ${qty} × ${name} at ${rate}`,
        expected: shop.stock.has(id) && shop.stock.get(id)! >= qty ? "ok" : 400,
        send: () => post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "stock_expense_return", product_id: id, product_name: name, quantity: qty, per_unit_amount: rate, expense_date: date,
        }),
        apply: (result) => {
            shop.stock.set(id, shop.stock.get(id)! - qty);
            const expenseId = Number(result.body.expense_item_id);
            shop.expenses.set(expenseId, { date, status: "posted", qty, rate, total: cents(qty * rate), fromReturn: true });
            shop.returns.set(Number(result.body.return_id), {
                type: "stock_expense_return", status: "posted", date, saleId: null, productId: id, productName: name, qty, total: cents(qty * rate), expenseId,
            });
        },
    };
}

function voidAReturn(random: Random, shop: Shop): Op | null {
    if (shop.returns.size === 0) return null;
    const id = random.pick([...shop.returns.keys()]);
    const ret = shop.returns.get(id)!;
    const sale = ret.saleId === null ? null : shop.sales.get(ret.saleId)!;
    let expected: Outcome = "ok";
    if (ret.status === "void" || sale?.status === "void") expected = 409;
    // Undoing a return that put goods back into stock takes them out again
    else if (ret.type === "sale_reduction_return" && (shop.stock.get(ret.productId!) ?? 0) < ret.qty) expected = 400;
    return {
        label: `void return #${id} (${ret.type}, ${ret.qty} × ${ret.productName})`,
        expected,
        send: () => voidCall(voidReturn, "/api/returns", id),
        apply: () => {
            if (sale) {
                const line = sale.lines.find((l) => l.name === ret.productName)!;
                line.qty = cents(line.qty + ret.qty);
                line.total = cents(line.total + ret.total);
                sale.grand = cents(sale.grand + ret.total);
            }
            if (ret.type === "stock_expense_return") shop.stock.set(ret.productId!, shop.stock.get(ret.productId!)! + ret.qty);
            if (ret.type === "sale_reduction_return") shop.stock.set(ret.productId!, shop.stock.get(ret.productId!)! - ret.qty);
            if (ret.expenseId !== null) shop.expenses.get(ret.expenseId)!.status = "void";
            ret.status = "void";
        },
    };
}

const WEIGHTED: [number, (random: Random, shop: Shop) => Op | null][] = [
    [4, sell], [1, voidAnInvoice], [2, stockIn], [2, stockOut], [1, count], [2, spend], [1, correct], [1, voidAnExpense],
    [2, (r, s) => returnFromInvoice(r, s, "sale_reduction_return")], [1, (r, s) => returnFromInvoice(r, s, "sale_reduction_expense_return")],
    [1, writeOffReturn], [2, voidAReturn],
];

function nextOp(random: Random, shop: Shop): Op {
    for (;;) {
        let roll = random.int(1, WEIGHTED.reduce((sum, [weight]) => sum + weight, 0));
        const [, make] = WEIGHTED.find(([weight]) => (roll -= weight) <= 0)!;
        const op = make(random, shop);
        if (op) return op;
    }
}

// ─── Comparing the model with the database and the reports ──────────────────

async function differences(shop: Shop): Promise<string[]> {
    const out: string[] = [];
    const dbStock = new Map((await query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks"))
        .map((r) => [Number(r.product_id), Number(r.quantity)]));
    for (const id of new Set([...dbStock.keys(), ...shop.stock.keys()])) {
        if (!near(dbStock.get(id), shop.stock.get(id))) out.push(`stock of product ${id}: database ${dbStock.get(id)}, model ${shop.stock.get(id)}`);
    }
    const dbSales = await query<{ sale_id: number; status: Status; grand_total: number }>("SELECT sale_id, status, grand_total FROM sales");
    if (dbSales.length !== shop.sales.size) out.push(`${dbSales.length} invoices in the database, ${shop.sales.size} in the model`);
    for (const s of dbSales) {
        const model = shop.sales.get(Number(s.sale_id));
        if (!model || model.status !== s.status || !near(model.grand, Number(s.grand_total))) {
            out.push(`invoice #${s.sale_id}: database ${s.status} ${s.grand_total}, model ${model?.status} ${model?.grand}`);
        }
    }
    for (const l of await query<{ sale_id: number; product_name: string; quantity: number; total: number }>("SELECT sale_id, product_name, quantity, total FROM sale_items")) {
        const model = shop.sales.get(Number(l.sale_id))?.lines.find((line) => line.name === l.product_name);
        if (!model || !near(model.qty, Number(l.quantity)) || !near(model.total, Number(l.total))) {
            out.push(`invoice #${l.sale_id} line ${l.product_name}: database ${l.quantity} / ${l.total}, model ${model?.qty} / ${model?.total}`);
        }
    }
    const dbExpenses = await query<{ expense_item_id: number; status: Status; total: number }>("SELECT expense_item_id, status, total FROM expenses");
    if (dbExpenses.length !== shop.expenses.size) out.push(`${dbExpenses.length} expenses in the database, ${shop.expenses.size} in the model`);
    for (const e of dbExpenses) {
        const model = shop.expenses.get(Number(e.expense_item_id));
        if (!model || model.status !== e.status || !near(model.total, Number(e.total))) {
            out.push(`expense #${e.expense_item_id}: database ${e.status} ${e.total}, model ${model?.status} ${model?.total}`);
        }
    }
    const dbReturns = await query<{ return_id: number; status: Status; total: number }>("SELECT return_id, status, total FROM returns");
    if (dbReturns.length !== shop.returns.size) out.push(`${dbReturns.length} returns in the database, ${shop.returns.size} in the model`);
    for (const r of dbReturns) {
        const model = shop.returns.get(Number(r.return_id));
        if (!model || model.status !== r.status || !near(model.total, Number(r.total))) {
            out.push(`return #${r.return_id}: database ${r.status} ${r.total}, model ${model?.status} ${model?.total}`);
        }
    }
    return out;
}

interface Range { from: string; to: string }
const within = (date: string, range: Range) => date >= range.from && date <= range.to;

// What every report must show for the period, worked out from the model alone
function expectedFigures(shop: Shop, range: Range) {
    const sales = [...shop.sales.values()].filter((s) => s.status === "posted" && within(s.date, range));
    const expenses = [...shop.expenses.values()].filter((e) => e.status === "posted" && within(e.date, range));
    // Returns taken off invoices that still count
    const returns = [...shop.returns.values()].filter((r) => r.status === "posted" && r.saleId !== null
        && shop.sales.get(r.saleId)!.status === "posted" && within(r.date, range));
    const revenue = cents(sales.reduce((sum, s) => sum + s.grand, 0));
    const spent = cents(expenses.reduce((sum, e) => sum + e.total, 0));
    return {
        revenue, expenses: spent, profit: cents(revenue - spent), invoices: sales.length, expense_count: expenses.length,
        units: sales.reduce((sum, s) => sum + s.lines.reduce((n, l) => n + l.qty, 0), 0),
        returns_value: cents(returns.reduce((sum, r) => sum + r.total, 0)), returns_count: returns.length,
    };
}

async function reportProblems(shop: Shop, range: Range): Promise<string[]> {
    const want = expectedFigures(shop, range);
    const q = `from=${range.from}&to=${range.to}`;
    const [overview, products, customers, expenseRep, invoiceList, expenseRegister] = await Promise.all([
        get(overviewReport, `/api/reports/overview?${q}`), get(productsReport, `/api/reports/products?${q}`),
        get(customersReport, `/api/reports/customers?${q}`), get(expensesReport, `/api/reports/expenses?${q}`),
        get(invoices, `/api/sales/invoices?${q}`), get(expenseList, `/api/expenses/list?${q}`),
    ]);
    const shown: [string, number | undefined, number][] = [
        ["overview revenue", overview.body.current?.revenue, want.revenue],
        ["overview expenses", overview.body.current?.expenses, want.expenses],
        ["overview profit", overview.body.current?.profit, want.profit],
        ["overview invoices", overview.body.current?.invoices, want.invoices],
        ["overview units sold", overview.body.current?.units_sold, want.units],
        ["overview returns value", overview.body.current?.returns_value, want.returns_value],
        ["overview returns count", overview.body.current?.returns_count, want.returns_count],
        ["products report revenue", products.body.totals?.revenue, want.revenue],
        ["products report units", products.body.totals?.units, want.units],
        ["customers report revenue", customers.body.totals?.revenue, want.revenue],
        ["expenses report total", expenseRep.body.totals?.total, want.expenses],
        ["invoice register posted amount", invoiceList.body.totals?.posted_amount, want.revenue],
        ["invoice register posted count", invoiceList.body.totals?.posted_count, want.invoices],
        ["expense register posted amount", expenseRegister.body.totals?.posted_amount, want.expenses],
        ["expense register posted count", expenseRegister.body.totals?.posted_count, want.expense_count],
    ];
    return shown.filter(([, got, expected]) => !near(got, expected)).map(([what, got, expected]) => `${what}: shows ${got}, expected ${expected}`);
}

async function dashboardAndStockProblems(shop: Shop): Promise<string[]> {
    const out: string[] = [];
    const october = expectedFigures(shop, { from: "2026-10-01", to: "2026-10-31" });
    const { body: board } = await get(dashboard, "/api/dashboard/summary?period=month&year=2026&month=10");
    if (!near(board.kpis?.totalSales, october.revenue)) out.push(`dashboard sales: shows ${board.kpis?.totalSales}, expected ${october.revenue}`);
    if (!near(board.kpis?.totalExpenses, october.expenses)) out.push(`dashboard expenses: shows ${board.kpis?.totalExpenses}, expected ${october.expenses}`);
    const { body: stock } = await get(stockReport, "/api/reports/stock");
    for (const row of stock.rows as { product_id: number; on_hand: number }[]) {
        if (!near(row.on_hand, shop.stock.get(row.product_id) ?? 0)) out.push(`stock report product ${row.product_id}: shows ${row.on_hand}, model ${shop.stock.get(row.product_id) ?? 0}`);
    }
    return out;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

const STEPS = 150;
const CHECK_EVERY = 25;

describe("model-based sequences of operations", () => {
    it.each([0, 1, 2])("sequence %i: the API, the database and every report agree with the model", async (offset) => {
        const random = createRandom(seedFromEnv() + offset);
        const shop = await loadShop();
        const baseline = await stockBaseline();
        const history: string[] = [];
        const outcomes = new Map<string, number>();

        for (let step = 1; step <= STEPS; step++) {
            const op = nextOp(random, shop);
            const result = await op.send();
            const outcome: Outcome | number = result.status < 300 ? "ok" : result.status;
            history.push(`${step}. ${op.label} → ${result.status}`);
            outcomes.set(String(outcome), (outcomes.get(String(outcome)) ?? 0) + 1);
            expect(outcome, `seed ${random.seed}, step ${step}: ${op.label}\n${JSON.stringify(result.body)}\n${history.slice(-10).join("\n")}`).toBe(op.expected);
            if (outcome === "ok") op.apply?.(result);

            if (step % CHECK_EVERY === 0 || step === STEPS) {
                const where = `seed ${random.seed}, after step ${step}\n${history.slice(-10).join("\n")}`;
                expect(await differences(shop), where).toEqual([]);
                expect(await invariantViolations(baseline), where).toEqual([]);
            }
        }

        for (const range of [{ from: "2026-10-01", to: "2026-10-31" }, { from: "2026-09-01", to: "2026-10-13" }, { from: "2026-09-30", to: "2026-09-30" }]) {
            expect(await reportProblems(shop, range), `seed ${random.seed}, reports for ${range.from} to ${range.to}`).toEqual([]);
        }
        expect(await dashboardAndStockProblems(shop), `seed ${random.seed}`).toEqual([]);
        // The sequence must exercise both accepted and refused operations
        expect(outcomes.get("ok"), JSON.stringify([...outcomes])).toBeGreaterThan(STEPS / 3);
        expect((outcomes.get("400") ?? 0) + (outcomes.get("409") ?? 0), JSON.stringify([...outcomes])).toBeGreaterThan(5);
    });
});

describe("returns on a voided invoice", () => {
    // voidSale puts back only what is left on the invoice and leaves its returns posted (app/services/sales.ts:28-60);
    // voidReturn then refuses them for good (app/services/returns.ts:324-326). Pinned here as the current design.
    it("stay posted, can no longer be voided, and drop out of the returns totals", async () => {
        const made = await post(saveReturn, "/api/expenses/save-return-expenses", {
            return_type: "sale_reduction_expense_return", sale_id: 2, sale_product_name: "Curd Pot", sale_quantity: 1, sale_per_unit_amount: 1200,
            expense_per_unit_amount: 500, expense_date: "2026-10-13",
        });
        expect(made.status).toBe(201);
        expect((await voidCall(voidSale, "/api/sales", 2)).status).toBe(200);

        const before = await query("SELECT status FROM returns WHERE return_id = 1");
        const again = await voidCall(voidReturn, "/api/returns", 1);
        expect(again.status).toBe(409);
        expect(again.body.message).toBe("Invoice #2 has been voided, so its returns can no longer be reversed.");
        expect(await query("SELECT status FROM returns WHERE return_id = 1")).toEqual(before);
        expect(before).toEqual([{ status: "posted" }]);

        const { body } = await get(overviewReport, "/api/reports/overview?from=2026-10-01&to=2026-10-31");
        expect(body.current.returns_count).toBe(0);
        // The write-off expense the return recorded can't be voided either, so it still counts
        expect((await voidCall(voidExpense, "/api/expenses", made.body.expense_item_id)).status).toBe(409);
        // October's seeded expenses (5000 + 1200 + 300) plus the write-off
        expect(body.current.expenses).toBe(5000 + 1200 + 300 + 500);
    });
});
