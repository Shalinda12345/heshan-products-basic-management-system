import { query, stockOf, ymd } from "../helpers/test-db";
import { expect, expectAlert, selectOptionContaining, test, type Page } from "./fixtures";

// The inline invoice builder: item rows have a Delete button, the last row adds a new item.
const invoiceTable = (page: Page) => page.locator("table").filter({ hasText: "Unit Price" });
const inlineRow = (page: Page) => invoiceTable(page).locator("tbody tr").last();
const invoiceRows = (page: Page) => invoiceTable(page).locator("tbody tr").filter({ has: page.getByRole("button", { name: "Delete" }) });
const quantityInput = (page: Page) => inlineRow(page).locator('input[type="number"]').first();
const priceInput = (page: Page) => inlineRow(page).locator('input[type="number"]').nth(1);
const addButton = (page: Page) => inlineRow(page).getByRole("button", { name: "+ Add" });

async function addLine(page: Page, product: string, quantity: number, price: number) {
    await selectOptionContaining(inlineRow(page).locator("select"), product);
    await quantityInput(page).fill(String(quantity));
    await priceInput(page).fill(String(price));
    await addButton(page).click();
    await expect(invoiceRows(page).filter({ hasText: product })).toHaveCount(1);
}

test.describe("new sale (invoice builder)", () => {
    test.beforeEach(async ({ page }) => {
        await page.goto("/pages/sales");
        await expect(page.locator("#customer")).toBeVisible();
        await expect(addButton(page)).toBeDisabled();
    });

    test("builds an invoice, posts it and deducts stock", async ({ page }) => {
        await selectOptionContaining(inlineRow(page).locator("select"), "Watalappan");
        await quantityInput(page).fill("3");
        await priceInput(page).fill("150");
        await expect(inlineRow(page)).toContainText("Rs. 450.00");
        await addButton(page).click();
        await expect(invoiceRows(page)).toHaveCount(1);

        await addLine(page, "Yogurt", 2, 80);
        await expect(invoiceRows(page)).toHaveCount(2);
        await expect(page.getByText("Rs. 610.00")).toBeVisible();

        const today = ymd(new Date());
        await page.locator("input[type=date]").fill(today);
        await page.locator("#customer").selectOption("Sunil Mart");
        await page.getByRole("button", { name: "Save Invoice" }).click();
        await expectAlert(page, "Invoice Posted Successfully!", "Invoice #7 for Sunil Mart has been saved");

        const [sale] = await query("SELECT customer_name, grand_total, sale_date FROM sales ORDER BY sale_id DESC LIMIT 1");
        expect(sale).toEqual({ customer_name: "Sunil Mart", grand_total: 610, sale_date: today });
        expect(await stockOf(1)).toBe(97);
        expect(await stockOf(2)).toBe(48);
        await expect(invoiceRows(page)).toHaveCount(0);
        await expect(page.locator("#customer")).toHaveValue("");
    });

    test("warns when the same product is added twice", async ({ page }) => {
        await addLine(page, "Watalappan", 1, 150);
        await selectOptionContaining(inlineRow(page).locator("select"), "Watalappan");
        await quantityInput(page).fill("2");
        await priceInput(page).fill("150");
        await addButton(page).click();
        await expectAlert(page, "Product Already Added", '"Watalappan" is already in this invoice');
        await expect(invoiceRows(page)).toHaveCount(1);
    });

    test("warns when the quantity is above the stock on hand", async ({ page }) => {
        await selectOptionContaining(inlineRow(page).locator("select"), "Curd Pot");
        await quantityInput(page).fill("6");
        await priceInput(page).fill("1200");
        await addButton(page).click();
        await expectAlert(page, "Insufficient Stock", 'Only 5 units of "Curd Pot" are available in stock.');
        await expect(invoiceRows(page)).toHaveCount(0);
    });

    test("removes a line from the invoice", async ({ page }) => {
        await addLine(page, "Watalappan", 1, 150);
        await addLine(page, "Ice Cream Tub", 1, 900);
        await invoiceRows(page).filter({ hasText: "Ice Cream Tub" }).getByRole("button", { name: "Delete" }).click();
        await expect(invoiceRows(page)).toHaveCount(1);
        await expect(invoiceRows(page)).toContainText("Watalappan");
    });

    test("requires a customer and a date before posting", async ({ page }) => {
        await addLine(page, "Yogurt", 1, 80);
        await page.getByRole("button", { name: "Save Invoice" }).click();
        await expectAlert(page, "Missing Customer");
        await page.locator("#customer").selectOption("Kamal Stores");
        // The date starts as today; clearing it must still block posting
        await expect(page.getByLabel("Invoice Date")).toHaveValue(ymd(new Date()));
        await page.getByLabel("Invoice Date").fill("");
        await page.getByRole("button", { name: "Save Invoice" }).click();
        await expectAlert(page, "Missing Date");
        expect((await query("SELECT COUNT(*) AS n FROM sales"))[0].n).toBe(6);
    });

    test("shows the server's reason when a sale is rejected", async ({ page }) => {
        await addLine(page, "Watalappan", 3, 150);
        // Stock changes after the page loaded (e.g. another cashier sold it)
        await query("UPDATE stocks SET quantity = 1 WHERE product_id = 1");
        await page.locator("input[type=date]").fill(ymd(new Date()));
        await page.locator("#customer").selectOption("Kamal Stores");
        await page.getByRole("button", { name: "Save Invoice" }).click();
        await expectAlert(page, "Save Failed", 'Insufficient stock for "Watalappan". Available: 1, Requested: 3');
        expect(await stockOf(1)).toBe(1);
    });
});
