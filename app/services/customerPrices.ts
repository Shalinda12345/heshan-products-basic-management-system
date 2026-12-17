import { db } from "../db";
import { customer_product_prices, customers, products } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { RequestError } from "../lib/api-error";
import { formatMoney } from "../lib/format";
import { roundMoney } from "../lib/money";
import { positiveId, positiveNumber } from "../lib/validation";
import { logActivity, type Actor, type RequestInfo } from "./activity";

export interface CustomerProductPrice {
    id: number;
    customer_id: number;
    product_id: number;
    selling_price: number;
    updated_at: string | null;
}

export async function listCustomerPrices(customer_id: number): Promise<CustomerProductPrice[]> {
    const rows = await db.select().from(customer_product_prices).where(eq(customer_product_prices.customer_id, customer_id));
    return rows.map(row => ({
        ...row,
        updated_at: row.updated_at ? row.updated_at.toISOString() : null
    }));
}

// The customer's and product's names, or a 404 when either does not exist (the table has no foreign keys)
async function namesOf(tx: Pick<typeof db, "select">, customer_id: number, product_id: number) {
    const [customer] = await tx.select({ name: customers.customer_name }).from(customers).where(eq(customers.customer_id, customer_id));
    if (!customer) throw new RequestError("Customer not found.", 404);
    const [product] = await tx.select({ name: products.product_name }).from(products).where(eq(products.product_id, product_id));
    if (!product) throw new RequestError("Product not found.", 404);
    return { customer: customer.name, product: product.name };
}

export async function setCustomerPrice(actor: Actor, customer_id: number, productId: unknown, sellingPrice: unknown, info: RequestInfo): Promise<void> {
    const product_id = positiveId(productId, "product id");
    // A special price of 0 would make the product impossible to invoice, so it must be above 0
    const price = roundMoney(positiveNumber(sellingPrice, "Selling price"));

    await db.transaction(async (tx) => {
        const names = await namesOf(tx, customer_id, product_id);
        const [existing] = await tx.select()
            .from(customer_product_prices)
            .where(and(eq(customer_product_prices.customer_id, customer_id), eq(customer_product_prices.product_id, product_id)));

        if (existing) {
            await tx.update(customer_product_prices)
                .set({ selling_price: price })
                .where(eq(customer_product_prices.id, existing.id));
        } else {
            await tx.insert(customer_product_prices)
                .values({ customer_id, product_id, selling_price: price });
        }

        await logActivity(tx, actor, {
            action: "customer.price_set",
            summary: `Set the price of "${names.product}" for ${names.customer} to ${formatMoney(price)}`,
            entityType: "customer",
            entityId: customer_id,
            details: { product_id, price },
        }, info);
    });
}

export async function deleteCustomerPrice(actor: Actor, customer_id: number, productId: unknown, info: RequestInfo): Promise<void> {
    const product_id = positiveId(productId, "product id");
    await db.transaction(async (tx) => {
        const names = await namesOf(tx, customer_id, product_id);
        await tx.delete(customer_product_prices)
            .where(and(eq(customer_product_prices.customer_id, customer_id), eq(customer_product_prices.product_id, product_id)));

        await logActivity(tx, actor, {
            action: "customer.price_delete",
            summary: `Removed the special price of "${names.product}" for ${names.customer}`,
            entityType: "customer",
            entityId: customer_id,
            details: { product_id },
        }, info);
    });
}
