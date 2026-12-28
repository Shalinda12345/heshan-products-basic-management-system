// Rules the data must satisfy after any sequence of operations, checked with SQL. invariantViolations() returns a
// description of every broken rule (an empty list when the data is consistent), so a test can assert `toEqual([])`
// and see exactly what broke. Used by the fuzz, concurrency and model-based tests.
//
// Money and quantities are DOUBLE(10,2), so amounts are compared to within half a cent.
import { MOVEMENT_TYPES } from "@/app/lib/stock";
import { query } from "./test-db";

// Stock levels before a test's operations. The seed (resetDatabase) sets stock directly, without ledger rows,
// so the ledger explains the change from these levels rather than the whole level.
export type StockBaseline = Map<number, number>;

export async function stockBaseline(): Promise<StockBaseline> {
    const rows = await query<{ product_id: number; quantity: number }>("SELECT product_id, quantity FROM stocks");
    return new Map(rows.map((row) => [Number(row.product_id), Number(row.quantity)]));
}

// Documents created by resetDatabase have no activity log entries; anything above these ids was made by the app
const SEEDED = { sale: 6, expense: 5 };
const EPS = 0.005;

const typesOf = (direction: "IN" | "OUT") =>
    Object.entries(MOVEMENT_TYPES).filter(([, type]) => type.direction === direction).map(([key]) => `'${key}'`).join(",");

export interface InvariantOptions {
    // Check that every invoice line's total is its quantity × price. Off when returns were priced differently
    // from the line (a sale-reduction return takes the client's price per unit, see returns.ts reduceSale).
    lineTotals?: boolean;
}

export async function invariantViolations(baseline: StockBaseline, options: InvariantOptions = {}): Promise<string[]> {
    const problems: string[] = [];
    const check = (rule: string, rows: unknown[]) => {
        if (rows.length) problems.push(`${rule}: ${JSON.stringify(rows.slice(0, 5))}${rows.length > 5 ? ` (+${rows.length - 5} more)` : ""}`);
    };

    // ── Stock and its ledger ─────────────────────────────────────────────────
    const stock = await query<{ product_id: number; quantity: number; net: number | null }>(`
        SELECT s.product_id, s.quantity,
               (SELECT SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END)
                FROM stock_movements m WHERE m.product_id = s.product_id) AS net
        FROM stocks s`);
    check("stock level is not the opening level plus the ledger's movements", stock
        .map((row) => ({ ...row, expected: (baseline.get(Number(row.product_id)) ?? 0) + Number(row.net ?? 0) }))
        .filter((row) => Math.abs(Number(row.quantity) - row.expected) > EPS));

    check("ledger rows for a product without a stock row", await query(
        "SELECT m.movement_id, m.product_id FROM stock_movements m LEFT JOIN stocks s ON s.product_id = m.product_id WHERE s.product_id IS NULL"
    ));

    const movements = await query<{ movement_id: number; product_id: number; direction: string; quantity: number; balance_after: number }>(
        "SELECT movement_id, product_id, direction, quantity, balance_after FROM stock_movements ORDER BY movement_id"
    );
    const running = new Map(baseline);
    const wrongBalances: unknown[] = [];
    for (const m of movements) {
        const balance = (running.get(Number(m.product_id)) ?? 0) + (m.direction === "IN" ? 1 : -1) * Number(m.quantity);
        running.set(Number(m.product_id), balance);
        if (Math.abs(balance - Number(m.balance_after)) > EPS) wrongBalances.push({ ...m, expected: balance });
    }
    check("balance_after is not the running balance", wrongBalances);

    check("negative stock", await query("SELECT product_id, quantity FROM stocks WHERE quantity < 0"));
    check("ledger movement of zero or less", await query("SELECT movement_id, quantity FROM stock_movements WHERE quantity <= 0"));
    check("ledger direction does not match the movement type", await query(`
        SELECT movement_id, direction, movement_type FROM stock_movements
        WHERE NOT ((direction = 'IN' AND movement_type IN (${typesOf("IN")})) OR (direction = 'OUT' AND movement_type IN (${typesOf("OUT")})))`));

    // ── Invoices ─────────────────────────────────────────────────────────────
    check("invoice total is not the sum of its lines", await query(`
        SELECT s.sale_id, s.grand_total, SUM(i.total) AS line_sum FROM sales s JOIN sale_items i ON i.sale_id = s.sale_id
        GROUP BY s.sale_id, s.grand_total HAVING ABS(s.grand_total - SUM(i.total)) > ${EPS}`));
    check("invoice without lines", await query("SELECT s.sale_id FROM sales s LEFT JOIN sale_items i ON i.sale_id = s.sale_id WHERE i.sale_id IS NULL"));
    if (options.lineTotals !== false) {
        check("invoice line total is not quantity × price", await query(
            `SELECT sale_detail_id, sale_id, quantity, selling_price, total FROM sale_items WHERE ABS(total - quantity * selling_price) > ${EPS}`
        ));
    }
    check("negative invoice line", await query("SELECT sale_detail_id, quantity, total FROM sale_items WHERE quantity < 0 OR total < 0"));

    // ── Posted / void documents ──────────────────────────────────────────────
    for (const table of ["sales", "expenses", "returns"]) {
        check(`${table}: unknown status`, await query(`SELECT status FROM ${table} WHERE status NOT IN ('posted', 'void')`));
        check(`${table}: void without who, when and why`, await query(
            `SELECT status, voided_at, voided_by, void_reason FROM ${table} WHERE status = 'void' AND (voided_at IS NULL OR voided_by IS NULL OR void_reason IS NULL OR void_reason = '')`
        ));
        check(`${table}: posted but carrying void details`, await query(
            `SELECT status, voided_at, voided_by, void_reason FROM ${table} WHERE status = 'posted' AND (voided_at IS NOT NULL OR voided_by IS NOT NULL OR void_reason IS NOT NULL)`
        ));
    }

    // ── Returns and expenses ─────────────────────────────────────────────────
    check("return not linked as its type requires", await query(`
        SELECT return_id, return_type, stock_id, sale_id, expense_item_id FROM returns WHERE
            (return_type = 'stock_expense_return' AND (stock_id IS NULL OR expense_item_id IS NULL OR sale_id IS NOT NULL)) OR
            (return_type = 'sale_reduction_return' AND (stock_id IS NULL OR sale_id IS NULL OR expense_item_id IS NOT NULL)) OR
            (return_type = 'sale_reduction_expense_return' AND (sale_id IS NULL OR expense_item_id IS NULL OR stock_id IS NOT NULL)) OR
            return_type NOT IN ('stock_expense_return', 'sale_reduction_return', 'sale_reduction_expense_return')`));
    check("return total is not quantity × price per unit", await query(
        `SELECT return_id, quantity, per_unit_amount, total FROM returns WHERE ABS(total - quantity * per_unit_amount) > ${EPS}`
    ));
    check("return linked to a missing expense", await query(
        "SELECT r.return_id, r.expense_item_id FROM returns r LEFT JOIN expenses e ON e.expense_item_id = r.expense_item_id WHERE r.expense_item_id IS NOT NULL AND e.expense_item_id IS NULL"
    ));
    check("void return whose expense is still posted", await query(
        "SELECT r.return_id, e.expense_item_id FROM returns r JOIN expenses e ON e.expense_item_id = r.expense_item_id WHERE r.status = 'void' AND e.status <> 'void'"
    ));
    check("expense total is not quantity × amount", await query(
        `SELECT expense_item_id, quantity, per_expense_amount, total FROM expenses WHERE quantity IS NOT NULL AND ABS(total - quantity * per_expense_amount) > ${EPS}`
    ));
    check("expense of zero or less", await query("SELECT expense_item_id, total FROM expenses WHERE total <= 0 OR per_expense_amount <= 0"));

    // ── Audit trail: every change the app made is in the activity log ────────
    const logged = (action: string, entity: string, idColumn: string, table: string, where = "TRUE") => query(
        `SELECT t.${idColumn} AS id FROM ${table} t WHERE ${where} AND NOT EXISTS (
            SELECT 1 FROM activity_log a WHERE a.action = '${action}' AND a.entity_type = '${entity}' AND CAST(a.entity_id AS UNSIGNED) = t.${idColumn})`
    );
    check("invoice without its sale.create log entry", await logged("sale.create", "sale", "sale_id", "sales", `t.sale_id > ${SEEDED.sale}`));
    check("void invoice without its sale.void log entry", await logged("sale.void", "sale", "sale_id", "sales", "t.status = 'void'"));
    check("return without its return.create log entry", await logged("return.create", "return", "return_id", "returns"));
    check("void return without its return.void log entry", await logged("return.void", "return", "return_id", "returns", "t.status = 'void'"));
    check("expense without its expense.create log entry", await logged(
        "expense.create", "expense", "expense_item_id", "expenses",
        `t.expense_item_id > ${SEEDED.expense} AND NOT EXISTS (SELECT 1 FROM returns r WHERE r.expense_item_id = t.expense_item_id)`
    ));
    check("void expense without its expense.void log entry", await logged(
        "expense.void", "expense", "expense_item_id", "expenses",
        "t.status = 'void' AND NOT EXISTS (SELECT 1 FROM returns r WHERE r.expense_item_id = t.expense_item_id)"
    ));

    return problems;
}
