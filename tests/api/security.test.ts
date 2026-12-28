// Security tests beyond the role matrix (access.test.ts): brute-force protection under concurrency, account
// enumeration, mass assignment, hostile input stored and searched safely, and the routes the matrix leaves out.
import { describe, expect, it } from "vitest";
import { POST as changePassword } from "@/app/api/account/password/route";
import { GET as customerList, POST as createCustomer } from "@/app/api/customers/route";
import { GET as productList, POST as createProduct } from "@/app/api/products/route";
import { GET as customersReport } from "@/app/api/reports/customers/route";
import { GET as expensesReport } from "@/app/api/reports/expenses/route";
import { GET as overviewReport } from "@/app/api/reports/overview/route";
import { GET as productsReport } from "@/app/api/reports/products/route";
import { GET as stockReport } from "@/app/api/reports/stock/route";
import { POST as saveSale } from "@/app/api/sales/save-sales/route";
import { GET as invoices } from "@/app/api/sales/invoices/route";
import { POST as createUser } from "@/app/api/users/route";
import { PATCH as updateUser } from "@/app/api/users/[id]/route";
import { MAX_FAILED_LOGINS, signIn, updateUser as updateUserService } from "@/app/services/users";
import { call, get, patch, post } from "../helpers/http";
import { TEST_PASSWORD, query, type TestUser } from "../helpers/test-db";

const info = { ip: "203.0.113.7", userAgent: "vitest" };

describe("brute-force protection", () => {
    // signIn reads failed_login_attempts, spends ~100 ms in scrypt, then writes back "what it read + 1"
    // (app/services/users.ts:61,86). Guesses sent together all read the same count: 8 at once count as 1, so the
    // 5-attempt lockout can be bypassed by guessing in parallel. Fix: increment in SQL (SET n = n + 1) or lock the row.
    it.fails("KNOWN DEFECT: counts every wrong password, even when they arrive at the same time", async () => {
        const attempts = MAX_FAILED_LOGINS + 3;
        const results = await Promise.all(Array.from({ length: attempts }, (_, i) => signIn("staff", `wrong-guess-${i}`, info)));
        expect(results.every((result) => !result.ok)).toBe(true);

        const [row] = await query<{ failed_login_attempts: number; locked_until: string | null }>(
            "SELECT failed_login_attempts, locked_until FROM users WHERE id = 4"
        );
        // MAX_FAILED_LOGINS wrong passwords lock the account, so the right password must now be refused
        expect(row.locked_until, `${attempts} simultaneous wrong passwords were counted as ${row.failed_login_attempts}`).not.toBeNull();
        expect((await signIn("staff", TEST_PASSWORD, info)).ok).toBe(false);
    });

    // From the 5th wrong password a real account answers "Too many failed attempts" while an unknown username keeps
    // answering "Invalid username or password", which tells an attacker which usernames exist
    // (app/services/users.ts:80-97). A locked account also answers without running scrypt, a timing difference too.
    it.fails("KNOWN DEFECT: answers the same for a real account and an unknown username, however many attempts", async () => {
        const real: string[] = [];
        const unknown: string[] = [];
        for (let i = 0; i < MAX_FAILED_LOGINS + 1; i++) {
            const a = await signIn("staff", `wrong-guess-${i}`, info);
            const b = await signIn("nobody-here", `wrong-guess-${i}`, info);
            real.push(a.ok ? "ok" : a.message);
            unknown.push(b.ok ? "ok" : b.message);
        }
        expect(real).toEqual(unknown);
    });
});

describe("mass assignment", () => {
    it("ignores account-control fields when creating a user", async () => {
        const { status, body } = await post(createUser, "/api/users", {
            username: "newbie", name: "New Person", role: "staff",
            id: 1, is_active: false, must_change_password: false, session_version: 9, password_hash: "injected",
            failed_login_attempts: 99, locked_until: "2030-01-01 00:00:00", last_login_at: "2030-01-01 00:00:00",
        });
        expect(status).toBe(201);
        const [row] = await query<Record<string, unknown>>(
            "SELECT id, is_active, must_change_password, session_version, password_hash, failed_login_attempts, locked_until, last_login_at FROM users WHERE username = 'newbie'"
        );
        expect(row.id).not.toBe(1);
        expect(row).toMatchObject({ is_active: 1, must_change_password: 1, session_version: 1, failed_login_attempts: 0, locked_until: null, last_login_at: null });
        expect(row.password_hash).toMatch(/^scrypt\$/);
        // The administrator's own row is untouched
        expect((await query("SELECT username FROM users WHERE id = 1"))[0]).toEqual({ username: "admin" });
        expect((await signIn("newbie", body.data.temporaryPassword, info)).ok).toBe(true);
    });

    it("ignores account-control fields when updating a user", async () => {
        const [before] = await query<Record<string, unknown>>("SELECT * FROM users WHERE id = 4");
        const { status } = await patch(updateUser, "/api/users/4", {
            name: "Saman S.", id: 99, username: "admin", password_hash: "injected", must_change_password: true,
            session_version: 99, failed_login_attempts: 50, locked_until: "2030-01-01 00:00:00",
        }, { params: { id: "4" } });
        expect(status).toBe(200);
        const [after] = await query<Record<string, unknown>>("SELECT * FROM users WHERE id = 4");
        expect(after).toMatchObject({
            id: 4, username: "staff", name: "Saman S.", password_hash: before.password_hash,
            must_change_password: before.must_change_password, failed_login_attempts: 0, locked_until: null,
        });
        expect((await signIn("staff", TEST_PASSWORD, info)).ok).toBe(true);
    });
});

describe("hostile input is stored and shown as plain text", () => {
    const payloads = [
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(1)>",
        "Robert'); DROP TABLE sales;--",
        "' OR '1'='1",
        "\" OR \"\"=\"",
        "100% _real_ \\ stuff",
        "=HYPERLINK(\"http://evil.example\")",
    ];

    it.each(payloads)("keeps the product name %j exactly as typed", async (name) => {
        const created = await post(createProduct, "/api/products", { product_name: name, unit_price: 10 });
        expect(created.status).toBe(201);
        const [row] = await query<{ product_name: string }>("SELECT product_name FROM products WHERE product_id = ?", [created.body.data?.product_id ?? created.body.product_id]);
        expect(row.product_name).toBe(name);
        const list = await get(productList, "/api/products");
        expect(JSON.stringify(list.body)).toContain(JSON.stringify(name).slice(1, -1));
        // Every table still exists and still has its seed rows
        expect((await query("SELECT COUNT(*) AS n FROM sales"))[0]).toEqual({ n: 6 });
    });

    it.each(payloads)("keeps the customer name %j exactly as typed", async (name) => {
        expect((await post(createCustomer, "/api/customers", { customer_name: name })).status).toBe(201);
        const [row] = await query<{ customer_name: string }>("SELECT customer_name FROM customers WHERE customer_name = ?", [name]);
        expect(row?.customer_name).toBe(name);
        expect((await get(customerList, "/api/customers")).status).toBe(200);
    });

    it("treats SQL and LIKE wildcards in a search as literal text", async () => {
        const all = await get(invoices, "/api/sales/invoices?status=all");
        expect(all.body.total).toBe(6);
        for (const q of ["%", "_", "%%", "' OR '1'='1", "\\", "1' OR 1=1 --"]) {
            const { status, body } = await get(invoices, `/api/sales/invoices?q=${encodeURIComponent(q)}`);
            expect(status, q).toBe(200);
            expect(body.total, q).toBe(0);
        }
    });

    it("finds an invoice whose customer name contains wildcard characters only by those characters", async () => {
        await post(createCustomer, "/api/customers", { customer_name: "50% Off_Shop" });
        const sale = await post(saveSale, "/api/sales/save-sales", {
            customer_name: "50% Off_Shop", sale_date: "2026-10-13", items: [{ product_name: "Yogurt", quantity: 1, selling_price: 80 }],
        });
        expect(sale.status).toBe(201);
        expect((await get(invoices, `/api/sales/invoices?q=${encodeURIComponent("50% Off_")}`)).body.total).toBe(1);
        expect((await get(invoices, `/api/sales/invoices?q=${encodeURIComponent("50_ Off")}`)).body.total).toBe(0);
    });
});

describe("routes outside the role matrix", () => {
    const range = "from=2026-10-01&to=2026-10-31";
    const reports: [string, (r: Request, c: unknown) => Promise<Response>, string][] = [
        ["overview", overviewReport, `/api/reports/overview?${range}`],
        ["products", productsReport, `/api/reports/products?${range}`],
        ["customers", customersReport, `/api/reports/customers?${range}`],
        ["expenses", expensesReport, `/api/reports/expenses?${range}`],
        ["stock", stockReport, `/api/reports/stock?${range}`],
    ];
    const expected: Record<TestUser, number> = { admin: 200, owner: 200, manager: 200, staff: 403, disabled: 401 };

    describe.each(reports)("the %s report", (_name, handler, path) => {
        it.each(Object.keys(expected) as TestUser[])("answers a %s", async (as) => {
            expect((await get(handler, path, { as })).status).toBe(expected[as]);
        });

        it("refuses a request that is not signed in", async () => {
            expect((await get(handler, path, { as: null })).status).toBe(401);
        });
    });

    it("only lets a signed-in user change their own password", async () => {
        expect((await post(changePassword, "/api/account/password", { current_password: TEST_PASSWORD, new_password: "Brand-new-1" }, { as: null })).status).toBe(401);
        expect((await post(changePassword, "/api/account/password", { current_password: TEST_PASSWORD, new_password: "Brand-new-1" }, { as: "disabled" })).status).toBe(401);
    });
});

describe("last administrator", () => {
    it("keeps at least one active administrator when two demote each other at the same time", async () => {
        await query("INSERT INTO users (id, username, name, role, password_hash, is_active) SELECT 9, 'admin2', 'Second Admin', 'admin', password_hash, 1 FROM users WHERE id = 1");
        const admin1 = { id: 1, username: "admin", name: "Asha Admin", role: "admin" as const };
        const admin2 = { id: 9, username: "admin2", name: "Second Admin", role: "admin" as const };
        const results = await Promise.allSettled([
            updateUserService(admin1, 9, { role: "manager" }, info),
            updateUserService(admin2, 1, { role: "manager" }, info),
        ]);
        const [{ n }] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1");
        expect(n).toBeGreaterThanOrEqual(1);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        // The loser is told why (409 conflict), not handed a database error
        const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toMatchObject({ name: "RequestError" });
    });
});

describe("error responses", () => {
    it("never reveal SQL, stack traces or file paths", async () => {
        const responses = await Promise.all([
            call(saveSale, "/api/sales/save-sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad json" }),
            post(saveSale, "/api/sales/save-sales", { customer_name: "Ghost Shop", sale_date: "2026-10-13", items: [{ product_name: "Yogurt", quantity: 1, selling_price: 1 }] }),
            get(invoices, "/api/sales/invoices?page=0"),
            get(invoices, "/api/sales/invoices?from=2026-13-01"),
        ]);
        for (const { status, body } of responses) {
            expect(status).toBeGreaterThanOrEqual(400);
            const text = JSON.stringify(body);
            expect(text).not.toMatch(/select |insert into|update `|\bat .+\.(ts|js):\d+|node_modules|[A-Z]:\\/i);
        }
    });
});
