// Load test against a running production server: concurrent reads, then concurrent invoices, measuring latency
// and checking that nothing fails with a 5xx and that stock, ledger and invoices still agree afterwards.
//
//   1. npx next build
//   2. Start the server on a separate database (its name must end in "_perf_test"; this script wipes it):
//        DATABASE_URL=<perf url> AUTH_SECRET=<secret> TZ=Asia/Colombo npx next start -p 3211
//   3. TEST_DATABASE_URL=<perf url> AUTH_SECRET=<same secret> TZ=Asia/Colombo npx tsx tests/load/load.ts
//
// Options (environment): BASE_URL (default http://127.0.0.1:3211), READS (600), SALES (300), CONCURRENCY (20).
import { invariantViolations, stockBaseline } from "../helpers/invariants";
import { createTestSchema, query, resetDatabase, sessionCookieFor, testDatabaseUrl } from "../helpers/test-db";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3211";
const READS = Number(process.env.READS ?? 600);
const SALES = Number(process.env.SALES ?? 300);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 20);

interface Sample { name: string; status: number; ms: number }

// Runs `jobs` with at most `limit` in flight at once
async function pool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
    const results: T[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: limit }, async () => {
        while (next < jobs.length) {
            const index = next++;
            results[index] = await jobs[index]();
        }
    }));
    return results;
}

async function timed(name: string, cookie: string, path: string, init: RequestInit = {}): Promise<Sample> {
    const started = performance.now();
    const response = await fetch(`${BASE}${path}`, { ...init, headers: { cookie, "Content-Type": "application/json", ...init.headers } });
    await response.arrayBuffer();
    return { name, status: response.status, ms: performance.now() - started };
}

function summary(samples: Sample[]) {
    const byName = new Map<string, Sample[]>();
    for (const s of samples) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
    const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
    return [...byName].map(([name, list]) => {
        const ms = list.map((s) => s.ms).sort((a, b) => a - b);
        const statuses: Record<number, number> = {};
        for (const s of list) statuses[s.status] = (statuses[s.status] ?? 0) + 1;
        return { name, n: list.length, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)), max: Math.round(ms[ms.length - 1]), statuses };
    });
}

async function main() {
    const name = new URL(testDatabaseUrl()).pathname.slice(1);
    if (!name.endsWith("_perf_test")) throw new Error(`Refusing to load-test "${name}": use a database whose name ends in "_perf_test".`);
    if (!process.env.AUTH_SECRET) throw new Error("Set AUTH_SECRET to the server's secret, so the session cookie is accepted.");

    await createTestSchema();
    await resetDatabase(new Date());
    // Plenty of stock, so invoices fail only for real reasons
    await query("UPDATE stocks SET quantity = 1000000");
    await query("INSERT INTO stocks (product_id, quantity) VALUES (5, 1000000)");
    const cookie = await sessionCookieFor("admin");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" });
    const month = today.slice(0, 7);

    // ── Reads ───────────────────────────────────────────────────────────────
    const READ_PATHS: [string, string][] = [
        ["dashboard", "/api/dashboard/summary?period=month"], ["stock", "/api/stock"], ["invoices", "/api/sales/invoices"],
        ["expense register", "/api/expenses/list"], ["overview report", `/api/reports/overview?from=${month}-01&to=${today}`],
        ["products report", `/api/reports/products?from=${month}-01&to=${today}`], ["stock report", "/api/reports/stock"],
        ["activity", "/api/activity"], ["sales page", "/pages/sales"],
    ];
    const reads = await pool(Array.from({ length: READS }, (_, i) => () => timed(READ_PATHS[i % READ_PATHS.length][0], cookie, READ_PATHS[i % READ_PATHS.length][1])), CONCURRENCY);

    // ── Writes: invoices of one line each (no lock-order deadlocks possible) ──
    const baseline = await stockBaseline();
    const products = [[1, "Watalappan"], [2, "Yogurt"], [3, "Curd Pot"], [4, "Ice Cream Tub"], [5, "Pudding Cup"]] as const;
    const sale = (lines: (typeof products)[number][]) => JSON.stringify({
        customer_name: "Kamal Stores", customer_id: 1, sale_date: today,
        items: lines.map(([id, product]) => ({ product_id: id, product_name: product, quantity: 1, selling_price: 100 })),
    });
    const single = await pool(Array.from({ length: SALES }, (_, i) => () =>
        timed("invoice, 1 line", cookie, "/api/sales/save-sales", { method: "POST", body: sale([products[i % products.length]]) })), CONCURRENCY);

    // ── Writes: invoices of three lines in varying order (the known deadlock) ──
    const multi = await pool(Array.from({ length: Math.round(SALES / 3) }, (_, i) => () => {
        const lines = [products[0], products[1], products[3]];
        return timed("invoice, 3 lines", cookie, "/api/sales/save-sales", { method: "POST", body: sale(i % 2 ? lines : [...lines].reverse()) });
    }), CONCURRENCY);

    const violations = await invariantViolations(baseline);
    const [{ invoices }] = await query<{ invoices: number }>("SELECT COUNT(*) invoices FROM sales WHERE sale_id > 6");
    const accepted = [...single, ...multi].filter((s) => s.status < 300).length;

    const result = {
        server: BASE, concurrency: CONCURRENCY,
        latency_ms: summary([...reads, ...single, ...multi]),
        invoices_accepted: accepted, invoices_in_database: Number(invoices),
        invariant_violations: violations,
    };
    console.log(JSON.stringify(result, null, 2));

    // Reads and one-line invoices must never fail; every accepted invoice must be stored, and the data consistent
    const unexpected = [...reads, ...single].filter((s) => s.status >= 500).length;
    const ok = unexpected === 0 && violations.length === 0 && accepted === Number(invoices);
    console.log(ok ? "LOAD TEST PASSED" : `LOAD TEST FAILED: ${unexpected} unexpected 5xx, ${violations.length} invariant violations`);
    process.exit(ok ? 0 : 1);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
