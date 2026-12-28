import { describe, expect, it } from "vitest";
import { sortActiveFirst, sortProductsForDisplay } from "@/app/lib/product-order";

const names = (rows: { product_name: string }[]) => rows.map((row) => row.product_name);

describe("sortProductsForDisplay", () => {
    it("lists the ice packets and drink cup in the agreed order", () => {
        const rows = [
            { product_name: "Drink Cup" },
            { product_name: "Rs. 30 Milk Ice Packet" },
            { product_name: "Rs. 20 Fruit Ice Packet" },
            { product_name: "Rs. 20 Milk Ice Packet" },
            { product_name: "Rs. 10 Fruit Ice Packet" },
            { product_name: "Rs. 10 Milk Ice Packet" },
        ];
        expect(names(sortProductsForDisplay(rows))).toEqual([
            "Rs. 10 Milk Ice Packet",
            "Rs. 10 Fruit Ice Packet",
            "Rs. 20 Milk Ice Packet",
            "Rs. 20 Fruit Ice Packet",
            "Rs. 30 Milk Ice Packet",
            "Drink Cup",
        ]);
    });

    it("puts products that are not in the list after the listed ones, by name", () => {
        const rows = [
            { product_name: "Zebra Cup" },
            { product_name: "Rs. 50 Special Packet" },
            { product_name: "Drink Cup" },
            { product_name: "Apple Juice" },
        ];
        expect(names(sortProductsForDisplay(rows))).toEqual([
            "Drink Cup",
            "Apple Juice",
            "Rs. 50 Special Packet",
            "Zebra Cup",
        ]);
    });

    it("does not mutate the input array", () => {
        const rows = [{ product_name: "Drink Cup" }, { product_name: "Rs. 10 Milk Ice Packet" }];
        sortProductsForDisplay(rows);
        expect(names(rows)).toEqual(["Drink Cup", "Rs. 10 Milk Ice Packet"]);
    });
});

describe("sortActiveFirst", () => {
    it("keeps active products before inactive ones, in display order inside each group", () => {
        const rows = [
            { product_name: "Zebra Cup", is_active: false },
            { product_name: "Drink Cup", is_active: true },
            { product_name: "Apple Juice", is_active: false },
            { product_name: "Rs. 10 Milk Ice Packet", is_active: true },
        ];
        const ordered = sortActiveFirst(sortProductsForDisplay(rows));
        expect(names(ordered)).toEqual(["Rs. 10 Milk Ice Packet", "Drink Cup", "Apple Juice", "Zebra Cup"]);
        expect(ordered.map((row) => row.is_active)).toEqual([true, true, false, false]);
    });

    it("does not mutate the input array", () => {
        const rows = [{ product_name: "B", is_active: false }, { product_name: "A", is_active: true }];
        sortActiveFirst(rows);
        expect(names(rows)).toEqual(["B", "A"]);
    });

    it("moves active products ahead of inactive ones that came first, keeping each group's order", () => {
        const rows = [
            { product_name: "Old 1", is_active: false },
            { product_name: "New 1", is_active: true },
            { product_name: "Old 2", is_active: false },
            { product_name: "New 2", is_active: true },
        ];
        expect(names(sortActiveFirst(rows))).toEqual(["New 1", "New 2", "Old 1", "Old 2"]);
    });
});
