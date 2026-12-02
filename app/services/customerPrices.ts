import { db } from "../db";
import { customer_product_prices } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { RequestError } from "../lib/api-error";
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

export async function setCustomerPrice(actor: Actor, customer_id: number, product_id: number, price: number, info: RequestInfo): Promise<void> {
    if (price < 0) throw new RequestError("Price cannot be negative.", 400);

    await db.transaction(async (tx) => {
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
            summary: `Set special price for product #${product_id} to ${price} for customer #${customer_id}`,
            entityType: "customer",
            entityId: customer_id,
            details: { product_id, price },
        }, info);
    });
}

export async function deleteCustomerPrice(actor: Actor, customer_id: number, product_id: number, info: RequestInfo): Promise<void> {
    await db.transaction(async (tx) => {
        await tx.delete(customer_product_prices)
            .where(and(eq(customer_product_prices.customer_id, customer_id), eq(customer_product_prices.product_id, product_id)));

        await logActivity(tx, actor, {
            action: "customer.price_delete",
            summary: `Removed special price for product #${product_id} for customer #${customer_id}`,
            entityType: "customer",
            entityId: customer_id,
            details: { product_id },
        }, info);
    });
}
