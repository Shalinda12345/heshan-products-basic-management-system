# E2E Test Report

## Target

- Local app: `http://localhost:3000`
- Account: local administrator
- Date: 2026-12-10

## Summary (updated after fix)

- Automated Playwright suite: **completed**
- Manual browser coverage: dashboard, expenses, stock, reports
- Original Sales page crash: **fixed**
- Remaining E2E failures: **9**, caused by the current inline invoice UI no longer exposing the legacy `Add Invoice Item` popup contract used by existing tests.

## ISSUE-001 — Sales page crashes on load (fixed)

- **Severity:** Critical
- **URL:** `/pages/sales`
- **Repro:** Sign in as an administrator, then open Sales.
- **Expected:** Sales entry/register UI loads.
- **Actual:** The page shows “Something went wrong on this page” and cannot be used.
- **Console evidence:** `ReferenceError: stockItems is not defined` in the `SalesPage` component.
- **Evidence:** `screenshots/issue-001-sales-crash.png`
- **Resolution:** Restored `stockItems` state in `app/pages/sales/page.tsx`.
- **Verification:** Sales page now loads without console errors; the crawl test for `/pages/sales` passes.

## Automated suite result

`npm run test:e2e` completed with **151 passed and 9 failed**. The build and server started successfully.

The 9 failures are dependent on the legacy `Add Invoice Item` button and popup form, while the current sales UI uses an inline invoice-item row. The page itself loads successfully.

## Manual smoke coverage

- Login and forced temporary-password change: passed
- Dashboard: loaded
- Expenses: loaded
- Stock control: loaded
- Reports / Profit & Loss: loaded
- Sales: failed with ISSUE-001
