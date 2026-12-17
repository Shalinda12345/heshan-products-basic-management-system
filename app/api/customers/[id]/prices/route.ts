import { NextResponse } from "next/server";
import { authorize } from "@/app/lib/auth";
import { RequestError, readErrorJson, readJson, writeErrorJson } from "@/app/lib/api-error";
import { actorOf } from "@/app/lib/auth";
import { positiveId } from "@/app/lib/validation";
import { requestInfo } from "@/app/services/activity";
import { listCustomerPrices, setCustomerPrice, deleteCustomerPrice } from "@/app/services/customerPrices";

export const dynamic = "force-dynamic";

// GET    /api/customers/:id/prices                  — the customer's special prices
// PUT    /api/customers/:id/prices { product_id, selling_price } — set (or change) one
// DELETE /api/customers/:id/prices?product_id=N     — remove one
export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
    const params = await props.params;
    const auth = await authorize(request);
    if (!auth.ok) return auth.response;
    try {
        const customerId = positiveId(params.id, "customer id");
        const prices = await listCustomerPrices(customerId);
        return NextResponse.json(prices, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        return readErrorJson(error, "Failed to fetch customer prices");
    }
}

export async function PUT(request: Request, props: { params: Promise<{ id: string }> }) {
    const params = await props.params;
    const auth = await authorize(request, "masterdata.manage");
    if (!auth.ok) return auth.response;
    try {
        const customerId = positiveId(params.id, "customer id");
        const body = await readJson(request);
        const { product_id, selling_price } = body;
        if (!product_id || selling_price === undefined) {
            throw new RequestError("product_id and selling_price are required.", 400);
        }
        await setCustomerPrice(actorOf(auth.user), customerId, product_id, selling_price, requestInfo(request));
        return NextResponse.json({ success: true });
    } catch (error) {
        return writeErrorJson(error, "Failed to set customer price:");
    }
}

export { PUT as PATCH };

export async function DELETE(request: Request, props: { params: Promise<{ id: string }> }) {
    const params = await props.params;
    const auth = await authorize(request, "masterdata.manage");
    if (!auth.ok) return auth.response;
    try {
        const customerId = positiveId(params.id, "customer id");
        const { searchParams } = new URL(request.url);
        const productId = searchParams.get("product_id");
        if (!productId) {
            throw new RequestError("product_id query parameter is required.", 400);
        }
        await deleteCustomerPrice(actorOf(auth.user), customerId, productId, requestInfo(request));
        return NextResponse.json({ success: true });
    } catch (error) {
        return writeErrorJson(error, "Failed to delete customer price:");
    }
}
