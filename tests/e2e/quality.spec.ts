// Cross-cutting quality checks in a real browser: accessibility (axe-core, WCAG 2.1 AA rules), keyboard use of
// dialogs, security headers and session handling, narrow phone screens, and form input the API tests can't reach.
import AxeBuilder from "@axe-core/playwright";
import { SESSION_COOKIE } from "@/app/lib/session";
import { query, TEST_PASSWORD, ymd } from "../helpers/test-db";
import { expect, field, selectOptionContaining, signIn, test, type Page } from "./fixtures";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const PAGES = [
    "/", "/pages/sales", "/pages/sales/daily-sales", "/pages/sales/weekly-sales", "/pages/sales/monthly-sales",
    "/pages/sales/custom-sales", "/pages/sales/items-sold", "/pages/sales/invoices",
    "/pages/expenses", "/pages/expenses/weekly-expenses", "/pages/expenses/monthly-expenses",
    "/pages/expenses/custom-expenses", "/pages/expenses/register", "/pages/expenses/returns", "/pages/stock",
    "/reports", "/reports/products", "/reports/customers", "/reports/expenses", "/reports/stock",
    "/admin", "/admin/products", "/admin/customers", "/admin/employees", "/admin/expense-categories",
    "/admin/users", "/admin/activity", "/account",
];

async function settle(page: Page) {
    await page.waitForLoadState("networkidle");
    await expect(page.locator("tr.animate-pulse")).toHaveCount(0);
}

// Each violation as "rule (impact): first offending element", so a failure says what to fix
async function axeViolations(page: Page): Promise<string[]> {
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    return violations.map((v) => `${v.id} (${v.impact}, ${v.nodes.length}×): ${v.nodes[0]?.target.join(" ")}`);
}

test.describe("accessibility (axe-core, WCAG 2.1 AA)", () => {
    for (const path of PAGES) {
        test(`${path} has no violations`, async ({ page }) => {
            await page.goto(path);
            await settle(page);
            expect(await axeViolations(page)).toEqual([]);
        });
    }

    test.describe("signed out", () => {
        test.use({ user: null });
        test("the sign-in page has no violations, before and after a failed sign-in", async ({ page }) => {
            await page.goto("/login");
            expect(await axeViolations(page)).toEqual([]);
            await signIn(page, "admin", "wrong-password");
            await expect(page.getByText(/Invalid username or password/)).toBeVisible();
            expect(await axeViolations(page)).toEqual([]);
        });
    });

    test("an open dialog has no violations", async ({ page }) => {
        await page.goto("/admin/products");
        await settle(page);
        await page.getByRole("button", { name: /add product/i }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        expect(await axeViolations(page)).toEqual([]);
    });

    // axe: color-contrast (serious). The alert's OK button is white text on bg-amber-500 for warnings
    // (app/components/ui/custom-alert/index.tsx:36,114), below the 4.5:1 that WCAG 1.4.3 asks of normal-size text.
    // The other alert kinds use white on emerald-500, rose-500 and blue-500 the same way. Fix: darker button fills
    // (the -700 shades) or dark text.
    test.fail("KNOWN DEFECT: an alert has no violations", async ({ page }) => {
        await page.goto("/pages/sales");
        await settle(page);
        // Adding a product that is already on the invoice explains the problem in an alert
        const row = page.locator("table").filter({ hasText: "Unit Price" }).locator("tbody tr").last();
        for (let i = 0; i < 2; i++) {
            await selectOptionContaining(row.locator("select"), "Watalappan");
            await row.locator('input[type="number"]').first().fill("1");
            await row.locator('input[type="number"]').nth(1).fill("150");
            await row.getByRole("button", { name: "+ Add" }).click();
        }
        await expect(page.locator("#alert-title")).toHaveText("Product Already Added");
        expect(await axeViolations(page)).toEqual([]);
    });
});

test.describe("keyboard use of dialogs", () => {
    test.beforeEach(async ({ page }) => {
        await page.goto("/admin/products");
        await settle(page);
        await page.getByRole("button", { name: /add product/i }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
    });

    test("opening a dialog moves focus into it", async ({ page }) => {
        expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    });

    // The dialog doesn't trap focus: after its last control, Tab moves on to the page behind it (the navigation
    // bar, the product list), which keyboard and screen-reader users can't see while the dialog covers it
    // (WCAG 2.4.3 Focus Order). Fix: keep Tab and Shift+Tab cycling inside the dialog while it is open.
    test.fail("KNOWN DEFECT: Tab keeps focus inside an open dialog", async ({ page }) => {
        const outside: string[] = [];
        for (let i = 0; i < 20; i++) {
            await page.keyboard.press("Tab");
            const where = await page.evaluate(() => (document.activeElement?.closest('[role="dialog"]') ? null
                : `${document.activeElement?.tagName} "${document.activeElement?.textContent?.trim().slice(0, 30)}"`));
            if (where) outside.push(`Tab ${i + 1}: ${where}`);
        }
        expect(outside).toEqual([]);
    });

    test("Escape closes the dialog", async ({ page }) => {
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
    });
});

test.describe("security headers", () => {
    test("pages and API answers forbid framing and MIME sniffing and limit the referrer", async ({ page }) => {
        for (const response of [await page.goto("/pages/sales"), await page.request.get("/api/stock")]) {
            const headers = response!.headers();
            expect(headers["x-frame-options"]).toBe("DENY");
            expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
            expect(headers["x-content-type-options"]).toBe("nosniff");
            expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
        }
    });

    test("API answers are never cached", async ({ page }) => {
        expect((await page.request.get("/api/stock")).headers()["cache-control"]).toContain("no-store");
    });
});

test.describe("signing out", () => {
    test.use({ user: null });

    // Signing out only deletes the browser's cookie (app/login/logout.ts:26-28). The signed token itself stays valid
    // for up to an hour (SESSION_MAX_AGE_SECONDS), so a copy taken before sign-out - from a shared computer, a proxy
    // log or malware - still works. Only a password change or an administrator's "sign out everywhere" revokes it
    // (users.session_version). Fix: bump session_version on sign-out, or keep a server-side list of ended sessions.
    test.fail("KNOWN DEFECT: a session cookie copied before signing out no longer works afterwards", async ({ browser }) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        await signIn(page, "admin", TEST_PASSWORD);
        await page.waitForURL((url) => !url.pathname.startsWith("/login"));
        const token = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)?.value;
        expect(token).toBeTruthy();

        await page.goto("/account");
        await page.getByRole("button", { name: /sign out/i }).last().click();
        await page.waitForURL(/\/login/);
        expect((await context.cookies()).map((c) => c.name)).not.toContain(SESSION_COOKIE);

        const replay = await context.request.get("/api/stock", { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
        expect(replay.status()).toBe(401);
        await context.close();
    });
});

test.describe("phone screens at 375px", () => {
    test.use({ viewport: { width: 375, height: 740 } });
    const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    for (const path of PAGES) {
        test(`${path} does not scroll sideways`, async ({ page }) => {
            await page.goto(path);
            await settle(page);
            expect(await overflow(page)).toBeLessThanOrEqual(0);
        });
    }

    test("the return form's invoice picker does not scroll the page sideways", async ({ page }) => {
        await page.goto("/pages/expenses");
        const form = page.locator("form").filter({ has: page.locator("input[type=date]") });
        await field(form, "Expenditure Date").fill(ymd(new Date()));
        await field(form, "Expense Category / Item").selectOption("Return");
        await field(form, "Return Type").selectOption("sale_reduction_return");
        await settle(page);
        await expect(form.locator("tbody tr").first()).toBeVisible();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
});

test.describe("forms", () => {
    test("a customer's special price is saved from the customers page", async ({ page }) => {
        await page.goto("/admin/customers");
        await settle(page);
        await page.getByRole("row", { name: /Kamal Stores/ }).getByRole("button", { name: "Prices" }).click();
        await page.locator("#customer-product").selectOption("2");
        await page.locator("#customer-custom-price").fill("70");
        await page.locator("#customer-custom-price").press("Enter");
        await expect(page.getByText("Saved custom product price.")).toBeVisible();
        expect(await query("SELECT customer_id, product_id, selling_price FROM customer_product_prices")).toEqual([{ customer_id: 1, product_id: 2, selling_price: 70 }]);
    });

    // The quantity box takes any number of decimals and the API doesn't round it (tests/api/robustness.test.ts), so
    // typing 1.005 × Rs. 100 posts an invoice whose line is stored as quantity 1, total 100.50: the customer is
    // charged for 1.005 units while the invoice shows 1. Fix: round to two decimals (or refuse more) in the API.
    test.fail("KNOWN DEFECT: an invoice line of 1.005 units is refused or stored with total = quantity × price", async ({ page }) => {
        await page.goto("/pages/sales");
        await expect(page.locator("#customer")).toBeVisible();
        const table = page.locator("table").filter({ hasText: "Unit Price" });
        const row = table.locator("tbody tr").last();
        await selectOptionContaining(row.locator("select"), "Watalappan");
        await row.locator('input[type="number"]').first().fill("1.005");
        await row.locator('input[type="number"]').nth(1).fill("100");
        await row.getByRole("button", { name: "+ Add" }).click();
        await page.locator("input[type=date]").fill(ymd(new Date()));
        await page.locator("#customer").selectOption("Sunil Mart");
        await page.getByRole("button", { name: "Save Invoice" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        const lines = await query<{ quantity: number; selling_price: number; total: number }>("SELECT quantity, selling_price, total FROM sale_items WHERE sale_id > 6");
        for (const line of lines) expect(Math.abs(line.total - line.quantity * line.selling_price), JSON.stringify(line)).toBeLessThan(0.005);
    });

    // The Activate/Deactivate buttons stay enabled while their change is saving (app/admin/products/page.tsx:191;
    // customers and employees alike), so every click sends another request. A double-click sometimes lands its
    // second click on the re-rendered "Activate" button and silently undoes the deactivation (seen in a run of the
    // plain double-click). Made deterministic here by slowing the save down. Fix: disable the button while saving.
    test.fail("KNOWN DEFECT: a second click while Deactivate is still saving sends nothing", async ({ page }) => {
        const patches: string[] = [];
        await page.route("**/api/products/1", async (route) => {
            if (route.request().method() === "PATCH") {
                patches.push(route.request().postData() ?? "");
                await new Promise((resolve) => setTimeout(resolve, 800));
            }
            await route.continue();
        });
        await page.goto("/admin/products");
        await settle(page);
        const button = page.getByRole("row", { name: /Watalappan/ }).getByRole("button", { name: "Deactivate" });
        await button.click();
        await button.click({ force: true, timeout: 2_000 }).catch(() => {});
        await expect(page.getByRole("row", { name: /Watalappan/ }).getByRole("button", { name: "Activate" })).toBeVisible();
        expect(patches, JSON.stringify(patches)).toHaveLength(1);
        expect(await query("SELECT is_active FROM products WHERE product_id = 1")).toEqual([{ is_active: 0 }]);
    });
});
