import { describe, expect, it } from "vitest";
import { DELETE as deletePrice, GET as listPrices, PUT as setPrice } from "@/app/api/customers/[id]/prices/route";
import { call, get } from "../helpers/http";
import { activityLog, query } from "../helpers/test-db";
import type { TestUser } from "../helpers/test-db";

// Seeded: customers 1 Kamal Stores, 2 Nimal Bakery, 3 Sunil Mart; products 1 Watalappan, 2 Yogurt, ...
const path = (customerId: number | string) => `/api/customers/${customerId}/prices`;

function put(customerId: number | string, body: unknown, as?: TestUser | null) {
    return call(setPrice, path(customerId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    }, { params: { id: String(customerId) }, as });
}

function remove(customerId: number | string, productId?: number | string, as?: TestUser | null) {
    const qs = productId === undefined ? "" : `?product_id=${productId}`;
    return call(deletePrice, path(customerId) + qs, { method: "DELETE" }, { params: { id: String(customerId) }, as });
}

const list = (customerId: number | string, as?: TestUser | null) =>
    get(listPrices, path(customerId), { params: { id: String(customerId) }, as });

const stored = () => query("SELECT customer_id, product_id, selling_price FROM customer_product_prices ORDER BY customer_id, product_id");

describe("customer special prices", () => {
    it("starts with no special prices", async () => {
        const { status, body, headers } = await list(1);
        expect(status).toBe(200);
        expect(body).toEqual([]);
        expect(headers.get("Cache-Control")).toBe("no-store");
    });

    it("sets a price, lists it and logs who set it", async () => {
        const { status, body } = await put(1, { product_id: 1, selling_price: "140.456" });
        expect(status).toBe(200);
        expect(body).toEqual({ success: true });

        const listed = await list(1);
        expect(listed.body).toEqual([
            { id: 1, customer_id: 1, product_id: 1, selling_price: 140.46, updated_at: expect.any(String) },
        ]);
        const [entry] = await activityLog();
        expect(entry).toMatchObject({
            action: "customer.price_set", entity_type: "customer", entity_id: "1", user_id: 1,
            summary: 'Set the price of "Watalappan" for Kamal Stores to Rs. 140.46',
        });
    });

    it("changes an existing price instead of adding a second one", async () => {
        await put(1, { product_id: 1, selling_price: 140 });
        await put(1, { product_id: 1, selling_price: 135 });
        expect(await stored()).toEqual([{ customer_id: 1, product_id: 1, selling_price: 135 }]);
    });

    it("keeps each customer's prices separate", async () => {
        await put(1, { product_id: 1, selling_price: 140 });
        await put(2, { product_id: 1, selling_price: 145 });
        await put(2, { product_id: 2, selling_price: 75 });
        expect((await list(1)).body.map((p: { product_id: number }) => p.product_id)).toEqual([1]);
        expect((await list(2)).body.map((p: { product_id: number; selling_price: number }) => [p.product_id, p.selling_price]))
            .toEqual([[1, 145], [2, 75]]);
        expect((await list(3)).body).toEqual([]);
    });

    it("removes a price and logs it", async () => {
        await put(1, { product_id: 1, selling_price: 140 });
        await put(1, { product_id: 2, selling_price: 70 });
        const { status } = await remove(1, 1);
        expect(status).toBe(200);
        expect(await stored()).toEqual([{ customer_id: 1, product_id: 2, selling_price: 70 }]);
        const entry = (await activityLog()).at(-1);
        expect(entry).toMatchObject({ action: "customer.price_delete", summary: 'Removed the special price of "Watalappan" for Kamal Stores' });
    });

    it.each([
        ["no product", { selling_price: 100 }, "product_id and selling_price are required."],
        ["no price", { product_id: 1 }, "product_id and selling_price are required."],
        ["a price of 0", { product_id: 1, selling_price: 0 }, "Selling price must be greater than 0."],
        ["a negative price", { product_id: 1, selling_price: -5 }, "Selling price must be greater than 0."],
        ["a price that is not a number", { product_id: 1, selling_price: "abc" }, "Selling price must be greater than 0."],
        ["a huge price", { product_id: 1, selling_price: 1e9 }, "Selling price is too large."],
        ["a fractional product id", { product_id: 1.5, selling_price: 100 }, "Invalid product id."],
    ])("refuses %s", async (_, body, message) => {
        const { status, body: res } = await put(1, body);
        expect(status).toBe(400);
        expect(res.message ?? res.error).toBe(message);
        expect(await stored()).toEqual([]);
    });

    it("refuses an unknown customer or product with 404 and stores nothing", async () => {
        const unknownCustomer = await put(999, { product_id: 1, selling_price: 100 });
        expect(unknownCustomer.status).toBe(404);
        expect(unknownCustomer.body.message ?? unknownCustomer.body.error).toBe("Customer not found.");
        const unknownProduct = await put(1, { product_id: 999, selling_price: 100 });
        expect(unknownProduct.status).toBe(404);
        expect(unknownProduct.body.message ?? unknownProduct.body.error).toBe("Product not found.");
        expect(await stored()).toEqual([]);
    });

    it.each(["abc", "0", "-1", "1.5"])("refuses the customer id %s", async (id) => {
        expect((await list(id)).status).toBe(400);
        expect((await put(id, { product_id: 1, selling_price: 100 })).status).toBe(400);
        expect((await remove(id, 1)).status).toBe(400);
    });

    it("requires product_id when removing", async () => {
        const { status } = await remove(1);
        expect(status).toBe(400);
    });

    it("lets every signed-in role read prices (cashiers need them to invoice)", async () => {
        await put(1, { product_id: 1, selling_price: 140 });
        expect((await list(1, "staff")).body).toHaveLength(1);
    });

    it("only lets roles that manage master data change prices", async () => {
        expect((await put(1, { product_id: 1, selling_price: 140 }, "staff")).status).toBe(403);
        expect((await remove(1, 1, "staff")).status).toBe(403);
        expect((await put(1, { product_id: 1, selling_price: 140 }, "manager")).status).toBe(200);
        expect(await stored()).toEqual([{ customer_id: 1, product_id: 1, selling_price: 140 }]);
    });

    it("refuses requests that are not signed in", async () => {
        expect((await list(1, null)).status).toBe(401);
        expect((await put(1, { product_id: 1, selling_price: 140 }, null)).status).toBe(401);
        expect((await remove(1, 1, null)).status).toBe(401);
    });
});
