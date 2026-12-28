// Stock page paths that stock.spec.ts does not cover: physical counts, what staff may do, inactive products in the
// form, back-dated movements, today's totals, the ledger's date filters, and a refusal that only the server can make.
import { query, stockOf, ymd } from "../helpers/test-db";
import { expect, expectAlert, field, selectOptionContaining, test, type Page } from "./fixtures";

const levels = (page: Page) => page.getByRole("table", { name: "Stock levels" });
const ledger = (page: Page) => page.getByRole("table", { name: "Stock movements" });
const row = (page: Page, product: string) => levels(page).locator("tbody tr").filter({ hasText: product });
const form = (page: Page) => page.getByRole("form", { name: "Stock movement form" });
const kpis = (page: Page) => page.getByTestId("stock-kpis");
const product = (page: Page) => field(form(page), "Product");
const ledgerRows = () => query<{ product_id: number; movement_type: string; quantity: number; movement_date: string }>(
    "SELECT product_id, movement_type, quantity, DATE_FORMAT(movement_date, '%Y-%m-%d') movement_date FROM stock_movements ORDER BY movement_id"
);

async function openStock(page: Page) {
    await page.goto("/pages/stock");
    await expect(levels(page).locator("tbody tr.animate-pulse")).toHaveCount(0);
}

const daysFromToday = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return ymd(d); };

test.describe("stock counts on the stock page", () => {
    test.beforeEach(async ({ page }) => {
        await openStock(page);
        await page.getByRole("button", { name: "☰ Count" }).click();
        await expect(page.getByRole("heading", { name: "Record Stock Count" })).toBeVisible();
    });

    test("previews the difference, then corrects the stock to the count", async ({ page }) => {
        await selectOptionContaining(product(page), "Watalappan");
        await field(form(page), "Counted quantity").fill("96");
        await expect(form(page)).toContainText("System 100 → counted 96");
        await expect(form(page)).toContainText("−4");
        await field(form(page), "Note (optional)").fill("Month-end count");
        await page.getByRole("button", { name: "Save Count" }).click();
        await expectAlert(page, "Stock Count Saved", '"Watalappan" corrected by −4 to 96.');

        await expect(row(page, "Watalappan")).toContainText("In Stock (96)");
        await expect(row(page, "Watalappan")).toContainText("−4");
        const entry = ledger(page).locator("tbody tr").first();
        await expect(entry).toContainText("Count Correction (−)");
        await expect(entry).toContainText("Stock count");
        await expect(entry).toContainText("Month-end count");
        expect(await stockOf(1)).toBe(96);
    });

    test("counts upwards, creating stock for a product that had none", async ({ page }) => {
        await selectOptionContaining(product(page), "Pudding Cup");
        await field(form(page), "Counted quantity").fill("12");
        await expect(form(page)).toContainText("+12");
        await page.getByRole("button", { name: "Save Count" }).click();
        await expectAlert(page, "Stock Count Saved", '"Pudding Cup" corrected by +12 to 12.');
        await expect(row(page, "Pudding Cup")).toContainText("In Stock (12)");
        await expect(ledger(page).locator("tbody tr").first()).toContainText("Count Correction (+)");
        expect(await stockOf(5)).toBe(12);
    });

    test("says so when the count matches, and moves nothing", async ({ page }) => {
        await selectOptionContaining(product(page), "Curd Pot");
        await field(form(page), "Counted quantity").fill("5");
        await expect(form(page)).toContainText("No difference");
        await page.getByRole("button", { name: "Save Count" }).click();
        await expectAlert(page, "Stock Count Saved", '"Curd Pot" matches the system at 5.');
        await expect(ledger(page)).toContainText("No stock movements");
        expect(await ledgerRows()).toEqual([]);
    });

    test("counts the shelf empty", async ({ page }) => {
        await selectOptionContaining(product(page), "Curd Pot");
        await field(form(page), "Counted quantity").fill("0");
        await page.getByRole("button", { name: "Save Count" }).click();
        await expectAlert(page, "Stock Count Saved", '"Curd Pot" corrected by −5 to 0.');
        await expect(row(page, "Curd Pot")).toContainText("Out of Stock (0)");
        await expect(kpis(page)).toContainText("Out of Stock3");
    });
});

test.describe("staff on the stock page", () => {
    test.use({ user: "staff" });

    test("can move stock in and out but has no Count mode", async ({ page }) => {
        await openStock(page);
        await expect(page.getByRole("button", { name: "▲ Stock In" })).toBeVisible();
        await expect(page.getByRole("button", { name: "▼ Stock Out" })).toBeVisible();
        await expect(page.getByRole("button", { name: "☰ Count" })).toHaveCount(0);

        await page.getByRole("button", { name: "▼ Stock Out" }).click();
        await selectOptionContaining(product(page), "Yogurt");
        await field(form(page), "Quantity").fill("2");
        await field(form(page), "Reason").selectOption({ label: "Internal Use" });
        await page.getByRole("button", { name: "Remove Stock" }).click();
        await expectAlert(page, "Stock Removed", 'Removed 2 units of "Yogurt" (Internal Use). New balance: 48.');
        await expect(ledger(page).locator("tbody tr").first()).toContainText("Saman Staff");
    });
});

test.describe("the movement form", () => {
    test("offers inactive products for stock-out and counts, never for stock-in", async ({ page }) => {
        await query("UPDATE products SET is_active = 0 WHERE product_name IN ('Ice Cream Tub', 'Milk Toffee')");
        await openStock(page);
        await expect(product(page).locator("option", { hasText: "Ice Cream Tub" })).toHaveCount(0);

        await page.getByRole("button", { name: "▼ Stock Out" }).click();
        await expect(product(page).locator("option", { hasText: "Ice Cream Tub" })).toHaveText("Ice Cream Tub — 20 in stock (inactive)");
        // Inactive with nothing in stock: nothing to remove, and hidden from the table too
        await expect(product(page).locator("option", { hasText: "Milk Toffee" })).toHaveCount(0);
        await expect(row(page, "Milk Toffee")).toHaveCount(0);

        await page.getByRole("button", { name: "☰ Count" }).click();
        await expect(product(page).locator("option", { hasText: "Ice Cream Tub" })).toHaveCount(1);
    });

    test("offers only the reasons that match the direction", async ({ page }) => {
        await openStock(page);
        await selectOptionContaining(product(page), "Watalappan");
        await expect(field(form(page), "Reason").locator("option")).toHaveText(["Production / Received", "Count Correction (+)"]);
        await page.getByRole("button", { name: "▼ Stock Out" }).click();
        await expect(field(form(page), "Reason").locator("option")).toHaveText(["Damaged / Expired", "Internal Use", "Count Correction (−)"]);
    });

    test("back-dates a movement, which then doesn't count as today's", async ({ page }) => {
        const yesterday = daysFromToday(-1);
        await openStock(page);
        await selectOptionContaining(product(page), "Yogurt");
        await field(form(page), "Quantity").fill("5");
        await field(form(page), "Date").fill(yesterday);
        await page.getByRole("button", { name: "Add Stock" }).click();
        await expectAlert(page, "Stock Added", "New balance: 55.");
        await expect(row(page, "Yogurt")).toContainText("In Stock (55)");
        await expect(kpis(page)).toContainText("Today In0");
        expect(await ledgerRows()).toEqual([{ product_id: 2, movement_type: "production", quantity: 5, movement_date: yesterday }]);
    });

    test("won't submit a future date", async ({ page }) => {
        await openStock(page);
        await selectOptionContaining(product(page), "Yogurt");
        await field(form(page), "Quantity").fill("5");
        await field(form(page), "Date").fill(daysFromToday(1));
        await page.getByRole("button", { name: "Add Stock" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(await ledgerRows()).toEqual([]);
        expect(await stockOf(2)).toBe(50);
    });

    test("adds up today's ins and outs in the tiles and the table", async ({ page }) => {
        await openStock(page);
        await selectOptionContaining(product(page), "Watalappan");
        await field(form(page), "Quantity").fill("10");
        await page.getByRole("button", { name: "Add Stock" }).click();
        await expectAlert(page, "Stock Added");

        await page.getByRole("button", { name: "▼ Stock Out" }).click();
        await selectOptionContaining(product(page), "Yogurt");
        await field(form(page), "Quantity").fill("4");
        await page.getByRole("button", { name: "Remove Stock" }).click();
        await expectAlert(page, "Stock Removed");

        await expect(kpis(page)).toContainText("Today In+10");
        await expect(kpis(page)).toContainText("Today Out−4");
        await expect(kpis(page)).toContainText("Units on Hand181");
        await expect(row(page, "Watalappan")).toContainText("+10");
        await expect(row(page, "Yogurt")).toContainText("−4");
    });

    test("shows the server's refusal when the stock went down after the page loaded, and changes nothing", async ({ page }) => {
        await openStock(page);
        await page.getByRole("button", { name: "▼ Stock Out" }).click();
        await selectOptionContaining(product(page), "Curd Pot");
        await field(form(page), "Quantity").fill("4");
        // Someone else takes 3 of the 5 meanwhile
        await query("UPDATE stocks SET quantity = 2 WHERE product_id = 3");
        await page.getByRole("button", { name: "Remove Stock" }).click();
        // Either the server refuses, or a live refresh got there first and the page refuses
        const dialog = page.getByRole("dialog");
        await expect(dialog.locator("#alert-title")).toHaveText(/Action Failed|Insufficient Stock/);
        await expect(dialog.locator("p")).toContainText(/Available: 2|Only 2 units/);
        expect(await stockOf(3)).toBe(2);
        expect(await ledgerRows()).toEqual([]);
    });
});

test.describe("the ledger's date filters", () => {
    test("show only movements in the chosen dates, and clear back to all", async ({ page }) => {
        const [today, lastWeek] = [daysFromToday(0), daysFromToday(-7)];
        await query(
            "INSERT INTO stock_movements (product_id, product_name, direction, movement_type, quantity, balance_after, movement_date) VALUES (1,'Watalappan','IN','production',5,105,?), (2,'Yogurt','OUT','damaged',2,48,?)",
            [lastWeek, today]
        );
        await openStock(page);
        await expect(ledger(page).locator("tbody tr")).toHaveCount(2);

        await page.getByLabel("From date").fill(today);
        await expect(ledger(page).locator("tbody tr")).toHaveCount(1);
        await expect(ledger(page)).toContainText("Yogurt");

        await page.getByLabel("From date").fill(lastWeek);
        await page.getByLabel("To date").fill(lastWeek);
        await expect(ledger(page).locator("tbody tr")).toHaveCount(1);
        await expect(ledger(page)).toContainText("Watalappan");

        await page.getByLabel("From date").fill(daysFromToday(-30));
        await page.getByLabel("To date").fill(daysFromToday(-20));
        await expect(ledger(page)).toContainText("Nothing matches these filters.");

        await page.getByRole("button", { name: "Clear" }).click();
        await expect(ledger(page).locator("tbody tr")).toHaveCount(2);
    });
});
