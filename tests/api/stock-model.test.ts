// Stock under pressure: a model-based test that checks the stock after every single step, and races between
// stock operations that concurrency.test.ts does not cover. Tests named "KNOWN DEFECT" fail today; see the comment
// above each.
//
// The model test drives random sequences of stock-ins, stock-outs, counts, single-line invoices, invoice voids and
// product (de)activation. Before each step a small model predicts whether the API must accept or refuse it, and
// after each step the API's answer, GET /api/stock, the stocks table and the newest ledger row must all agree with
// the model. Seeded: TEST_SEED=<n> explores other sequences; failures name the seed and the steps so far.
// Quantities are multiples of 0.25, so every sum is exact.
import { beforeEach, describe, expect, it } from "vitest";
import { PATCH as updateProduct } from "@/app/api/products/[id]/route";
import { POST as voidSale } from "@/app/api/sales/[id]/void/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { POST as countStock } from "@/app/api/stock/adjust/route";
import * as stock from "@/app/api/stock/route";
import { get, patch, post, warmUpConnections, type CallResult } from "../helpers/http";
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { createRandom, seedFromEnv, type Random } from "../helpers/random";
import { query, stockOf } from "../helpers/test-db";

const TODAY = "2026-10-13";
const PRODUCTS = [[1, "Watalappan"], [2, "Yogurt"], [3, "Curd Pot"], [4, "Ice Cream Tub"], [5, "Pudding Cup"], [6, "Milk Toffee"]] as const;
const IN_TYPES = ["production", "adjustment_in"];
const OUT_TYPES = ["damaged", "internal_use", "adjustment_out"];

const together = <T,>(count: number, make: (i: number) => Promise<T>) => Promise.all(Array.from({ length: count }, (_, i) => make(i)));
const ok = (results: CallResult[]) => results.filter((r) => r.status < 300);
const describeAll = (results: CallResult[]) => JSON.stringify(results.map((r) => [r.status, r.body?.message ?? r.body?.error]));
const move = (body: Record<string, unknown>) => post(stock.POST, "/api/stock", body);
const count = (productId: number, counted: number) => post(countStock, "/api/stock/adjust", { product_id: productId, counted_quantity: counted });
const sell = (productId: number, name: string, quantity: number) => post(saveSale, "/api/sales/save-sales", {
    customer_name: "Kamal Stores", customer_id: 1, sale_date: TODAY, items: [{ product_id: productId, product_name: name, quantity, selling_price: 100 }],
});
const voidInvoice = (id: number) => post(voidSale, `/api/sales/${id}/void`, { reason: "Model-based test" }, { params: { id: String(id) } });

// ─── Model ───────────────────────────────────────────────────────────────────

interface Shop {
    stock: Map<number, number>; // no entry: the product has no stock row
    active: Map<number, boolean>;
    sales: Map<number, { void: boolean; lines: { productId: number; qty: number }[] }>;
}

async function loadShop(): Promise<Shop> {
    const shop: Shop = { stock: new Map(), active: new Map(), sales: new Map() };
    for (const r of await query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks")) shop.stock.set(Number(r.product_id), Number(r.quantity));
    for (const r of await query<{ product_id: number; is_active: number }>("SELECT product_id, is_active FROM products")) shop.active.set(Number(r.product_id), !!r.is_active);
    for (const r of await query<{ sale_id: number; product_id: number; quantity: number }>("SELECT sale_id, product_id, quantity FROM sale_items")) {
        const sale = shop.sales.get(Number(r.sale_id)) ?? { void: false, lines: [] };
        sale.lines.push({ productId: Number(r.product_id), qty: Number(r.quantity) });
        shop.sales.set(Number(r.sale_id), sale);
    }
    return shop;
}

interface Step {
    label: string;
    expected: "ok" | 400 | 409;
    send: () => Promise<CallResult>;
    // Checks the accepted answer against the model (before the model is updated), then updates the model
    accept: (result: CallResult) => void;
    // Products whose newest ledger row must show the model's balance after the step
    moves: number[];
}

const level = (shop: Shop, id: number) => shop.stock.get(id) ?? 0;

function receive(random: Random, shop: Shop): Step {
    const [id, name] = random.pick(PRODUCTS);
    const quantity = random.pick([0.25, 1, 2.5, 10]);
    const type = random.pick(IN_TYPES);
    const date = random.pick([TODAY, TODAY, "2026-10-01"]);
    return {
        label: `receive ${quantity} × ${name} (${type}) on ${date}`,
        expected: shop.active.get(id) ? "ok" : 400,
        send: () => move({ product_id: id, quantity, direction: "IN", movement_type: type, movement_date: date }),
        accept: (result) => {
            expect(result.body.data).toMatchObject({ product_id: id, quantity: level(shop, id) + quantity, direction: "IN", movement_type: type });
            shop.stock.set(id, level(shop, id) + quantity);
        },
        moves: [id],
    };
}

function remove(random: Random, shop: Shop): Step {
    const [id, name] = random.pick(PRODUCTS);
    const quantity = random.pick([0.5, 1, 3, 7]);
    const type = random.pick(OUT_TYPES);
    return {
        label: `remove ${quantity} × ${name} (${type})`,
        expected: shop.stock.has(id) && level(shop, id) >= quantity ? "ok" : 400,
        send: () => move({ product_id: id, quantity, direction: "OUT", movement_type: type }),
        accept: (result) => {
            expect(result.body.data).toMatchObject({ product_id: id, quantity: level(shop, id) - quantity, direction: "OUT", movement_type: type });
            shop.stock.set(id, level(shop, id) - quantity);
        },
        moves: [id],
    };
}

function countShelf(random: Random, shop: Shop): Step {
    const [id, name] = random.pick(PRODUCTS);
    const counted = random.pick([0, 2.5, 5, 18, 40]);
    return {
        label: `count ${name} as ${counted}`,
        expected: "ok",
        send: () => count(id, counted),
        accept: (result) => {
            const before = level(shop, id);
            expect(result.body.data).toMatchObject({ product_id: id, before, counted, difference: counted - before });
            expect(result.body.data.movement_id === null).toBe(counted === before);
            if (counted !== before) shop.stock.set(id, counted);
        },
        moves: [id],
    };
}

function invoice(random: Random, shop: Shop): Step {
    const [id, name] = random.pick(PRODUCTS);
    const quantity = random.pick([0.5, 1, 2]);
    return {
        label: `sell ${quantity} × ${name}`,
        expected: shop.active.get(id) && shop.stock.has(id) && level(shop, id) >= quantity ? "ok" : 400,
        send: () => sell(id, name, quantity),
        accept: (result) => {
            shop.stock.set(id, level(shop, id) - quantity);
            shop.sales.set(Number(result.body.sale_id), { void: false, lines: [{ productId: id, qty: quantity }] });
        },
        moves: [id],
    };
}

function voidOne(random: Random, shop: Shop): Step {
    const id = random.pick([...shop.sales.keys()]);
    const sale = shop.sales.get(id)!;
    return {
        label: `void invoice #${id}`,
        expected: sale.void ? 409 : "ok",
        send: () => voidInvoice(id),
        accept: () => {
            for (const line of sale.lines) if (line.qty > 0) shop.stock.set(line.productId, level(shop, line.productId) + line.qty);
            sale.void = true;
        },
        moves: sale.lines.map((l) => l.productId),
    };
}

function toggle(random: Random, shop: Shop): Step {
    const [id, name] = random.pick(PRODUCTS);
    const next = !shop.active.get(id);
    return {
        label: `${next ? "reactivate" : "deactivate"} ${name}`,
        expected: "ok",
        send: () => patch(updateProduct, `/api/products/${id}`, { is_active: next }, { params: { id: String(id) } }),
        accept: () => { shop.active.set(id, next); },
        moves: [],
    };
}

const STEP_KINDS: [number, (random: Random, shop: Shop) => Step][] = [
    [5, receive], [5, remove], [3, countShelf], [4, invoice], [2, voidOne], [1, toggle],
];

function nextStep(random: Random, shop: Shop): Step {
    let roll = random.int(1, STEP_KINDS.reduce((sum, [weight]) => sum + weight, 0));
    for (const [weight, make] of STEP_KINDS) {
        roll -= weight;
        if (roll <= 0) return make(random, shop);
    }
    throw new Error("unreachable");
}

// Everything that shows a stock level must agree with the model
async function expectShopMatches(shop: Shop, context: string) {
    const rows = await query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks ORDER BY product_id");
    expect(rows.map((r) => [Number(r.product_id), Number(r.quantity)]), `stocks table, ${context}`)
        .toEqual([...shop.stock.entries()].sort((a, b) => a[0] - b[0]));
    const { body } = await get(stock.GET, "/api/stock");
    for (const [id] of PRODUCTS) {
        const shown = (body as { product_id: number; quantity: number; is_active: boolean }[]).find((p) => p.product_id === id)!;
        expect([shown.quantity, shown.is_active], `GET /api/stock for product ${id}, ${context}`).toEqual([level(shop, id), shop.active.get(id)]);
    }
}

describe("model-based stock sequences", () => {
    const STEPS = 60;

    it.each([0, 1, 2])("sequence %i: every step is predicted, and every view of stock agrees after it", async (offset) => {
        const seed = seedFromEnv() + offset * 7919;
        const random = createRandom(seed);
        const baseline = await stockBaseline();
        const shop = await loadShop();
        const history: string[] = [];
        let refused = 0;

        for (let i = 0; i < STEPS; i++) {
            const step = nextStep(random, shop);
            history.push(`${i + 1}. ${step.label}`);
            const context = `seed ${seed}, after:\n${history.slice(-8).join("\n")}`;
            const lastMovement = (await query<{ id: number | null }>("SELECT MAX(movement_id) id FROM stock_movements"))[0].id ?? 0;

            const result = await step.send();
            if (step.expected === "ok") {
                expect(result.status, `${context}\n${JSON.stringify(result.body)}`).toBeLessThan(300);
                step.accept(result);
            } else {
                expect(result.status, `${context}\n${JSON.stringify(result.body)}`).toBe(step.expected);
                refused++;
                // A refused step writes no ledger rows
                expect((await query<{ id: number | null }>("SELECT MAX(movement_id) id FROM stock_movements"))[0].id ?? 0, context).toBe(lastMovement);
            }

            await expectShopMatches(shop, context);
            if (step.expected === "ok") {
                for (const id of step.moves) {
                    const [newest] = await query<{ movement_id: number; balance_after: number }>(
                        "SELECT movement_id, balance_after FROM stock_movements WHERE product_id = ? ORDER BY movement_id DESC LIMIT 1", [id]);
                    // A count that matched moves nothing; otherwise the product's newest row is this step's and shows the new level
                    if (newest && newest.movement_id > lastMovement) expect(Number(newest.balance_after), `newest ledger row of product ${id}, ${context}`).toBe(level(shop, id));
                }
            }
        }

        expect(await invariantViolations(baseline), `seed ${seed}`).toEqual([]);
        // The sequences must exercise both outcomes to mean anything
        expect(refused, `seed ${seed}: refused steps`).toBeGreaterThan(0);
        expect(refused, `seed ${seed}: refused steps`).toBeLessThan(STEPS);
    }, 120_000);
});

// ─── Races ───────────────────────────────────────────────────────────────────

describe("stock operations racing each other", () => {
    beforeEach(async () => {
        await warmUpConnections(stock.GET, "/api/stock", 10);
    });

    it("many stock-ins of the same product at once all count, each with its own balance", async () => {
        const baseline = await stockBaseline();
        const results = await together(10, () => move({ product_id: 1, quantity: 1.5 }));
        expect(ok(results), describeAll(results)).toHaveLength(10);
        expect(await stockOf(1)).toBe(115);
        const balances = results.map((r) => r.body.data.quantity).sort((a: number, b: number) => a - b);
        expect(balances).toEqual(Array.from({ length: 10 }, (_, i) => 100 + 1.5 * (i + 1)));
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("stock-outs racing to drain a product: exactly the stock is taken, never more", async () => {
        const baseline = await stockBaseline();
        // Watalappan has 100: twenty of these fit, five must be refused
        const results = await together(25, () => move({ product_id: 1, quantity: 5, direction: "OUT", movement_type: "internal_use" }));
        expect(ok(results), describeAll(results)).toHaveLength(20);
        expect(results.filter((r) => r.status === 400), describeAll(results)).toHaveLength(5);
        expect(await stockOf(1)).toBe(0);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("counts to different figures at once: one figure wins, and the ledger explains it", async () => {
        const baseline = await stockBaseline();
        const figures = [10, 20, 30, 40, 100];
        const results = await Promise.all(figures.map((counted) => count(1, counted)));
        expect(results.filter((r) => r.status >= 300), describeAll(results)).toEqual([]);
        const final = await stockOf(1);
        expect(figures).toContain(final);
        // Each count saw the level the previous one left, so the differences add up to the change
        const differences = results.reduce((sum, r) => sum + r.body.data.difference, 0);
        expect(100 + differences).toBe(final);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("a stock-in and a stock-out that only fits after it: either order is fine, and the books balance", async () => {
        const baseline = await stockBaseline();
        // Curd Pot has 5: removing 8 only works if the 5 arrive first
        const [received, removed] = await Promise.all([move({ product_id: 3, quantity: 5 }), move({ product_id: 3, quantity: 8, direction: "OUT" })]);
        expect(received.status).toBe(200);
        expect([200, 400]).toContain(removed.status);
        expect(await stockOf(3)).toBe(removed.status === 200 ? 2 : 10);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("a first stock-in and a stock-out racing on a product with no stock row never fail with a server error", async () => {
        const baseline = await stockBaseline();
        const results = await Promise.all([move({ product_id: 5, quantity: 4 }), move({ product_id: 5, quantity: 1, direction: "OUT" })]);
        expect(results.filter((r) => r.status >= 500), describeAll(results)).toEqual([]);
        expect(results[0].status).toBe(200);
        expect(await stockOf(5)).toBe(results[1].status === 200 ? 3 : 4);
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    // countStock reads the product's stock row with SELECT ... FOR UPDATE before writing (app/services/stock.ts:164).
    // When the product has no stock row yet, that read takes a gap lock instead, which doesn't block another
    // transaction's gap lock: both counts then try to insert the first stock row, each waits for the other's gap
    // lock, and MariaDB kills one with ER_LOCK_DEADLOCK, answered as a 500 "A database error occurred".
    // stockLedger.ts:59-60 avoids exactly this for stock-ins; countStock reintroduces it.
    // Fix: don't lock-read a missing row (insert the zero row first with INSERT IGNORE, then lock it), or retry on deadlock.
    it.fails("KNOWN DEFECT: two counts at once of a product with no stock row both go through", async () => {
        const baseline = await stockBaseline();
        for (let round = 0; round < 5; round++) {
            await query("DELETE FROM stocks WHERE product_id = 5");
            await query("DELETE FROM stock_movements WHERE product_id = 5");
            const results = await Promise.all([count(5, 6), count(5, 9)]);
            expect(results.filter((r) => r.status >= 500), `round ${round}: ${describeAll(results)}`).toEqual([]);
            expect(await query("SELECT COUNT(*) n FROM stocks WHERE product_id = 5")).toEqual([{ n: 1 }]);
            expect([6, 9]).toContain(await stockOf(5));
        }
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    // Unlike two counts, this pair is safe: the stock-in doesn't lock-read first, so it simply waits on the count's
    // gap lock and then adds to the row the count created
    it("a count and a first stock-in at once on a product with no stock row both go through", async () => {
        const baseline = await stockBaseline();
        for (let round = 0; round < 5; round++) {
            await query("DELETE FROM stocks WHERE product_id = 5");
            await query("DELETE FROM stock_movements WHERE product_id = 5");
            const results = await Promise.all([count(5, 6), move({ product_id: 5, quantity: 4 })]);
            expect(results.filter((r) => r.status >= 500), `round ${round}: ${describeAll(results)}`).toEqual([]);
            // Counted then received (10), or received then counted (6)
            expect([6, 10]).toContain(await stockOf(5));
        }
        expect(await invariantViolations(baseline)).toEqual([]);
    });

    it("a stress run of mixed stock operations keeps every rule, with no server errors", async () => {
        const baseline = await stockBaseline();
        const random = createRandom(seedFromEnv() + 104729);
        // Products that already have a stock row (the no-row case is the known defect above); single-line
        // invoices only (opposite-order multi-line invoices deadlock, see concurrency.test.ts)
        const pool = PRODUCTS.filter(([id]) => id !== 5);
        const operation = (): (() => Promise<CallResult>) => {
            const [id, name] = random.pick(pool);
            switch (random.int(0, 5)) {
                case 0: return () => move({ product_id: id, quantity: random.pick([1, 2.5]), direction: "IN", movement_type: random.pick(IN_TYPES) });
                case 1: case 2: return () => move({ product_id: id, quantity: random.pick([1, 3, 6]), direction: "OUT", movement_type: random.pick(OUT_TYPES) });
                case 3: return () => count(id, random.pick([0, 4, 30]));
                case 4: return () => sell(id, name, random.pick([1, 2]));
                default: return () => voidInvoice(random.int(1, 6));
            }
        };
        const all: CallResult[] = [];
        for (let batch = 0; batch < 6; batch++) {
            const jobs = Array.from({ length: 12 }, operation);
            all.push(...await Promise.all(jobs.map((job) => job())));
            expect(await query("SELECT product_id, quantity FROM stocks WHERE quantity < 0"), `batch ${batch}`).toEqual([]);
        }
        expect(all.filter((r) => r.status >= 500), describeAll(all)).toEqual([]);
        expect(all.every((r) => [200, 201, 400, 409].includes(r.status)), describeAll(all)).toBe(true);
        expect(ok(all).length).toBeGreaterThan(all.length / 3);
        expect(await invariantViolations(baseline)).toEqual([]);
    }, 120_000);
});
