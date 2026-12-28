import { describe, expect, it } from "vitest";
import {
    PERMISSIONS, ROLES, ROLE_INFO, canOpenPage, canSeeCosts, hasPermission, homePathFor, isRole, pagePermission, permissionsFor,
    type Permission, type Role,
} from "@/app/lib/permissions";

describe("roles", () => {
    it("gives administrators every permission", () => {
        expect(permissionsFor("admin").sort()).toEqual((Object.keys(PERMISSIONS) as Permission[]).sort());
    });

    it("gives owners everything except managing user accounts", () => {
        expect(hasPermission("owner", "users.manage")).toBe(false);
        expect(hasPermission("owner", "activity.view")).toBe(true);
        expect(hasPermission("owner", "reports.view")).toBe(true);
    });

    it("keeps the activity log and user accounts away from managers", () => {
        expect(hasPermission("manager", "activity.view")).toBe(false);
        expect(hasPermission("manager", "users.manage")).toBe(false);
        expect(hasPermission("manager", "sales.void")).toBe(true);
        expect(hasPermission("manager", "masterdata.manage")).toBe(true);
    });

    it("lets staff record sales, expenses and stock but nothing more", () => {
        expect(permissionsFor("staff").sort()).toEqual(["expenses.create", "sales.create", "sales.view", "stock.move", "stock.view"]);
    });

    it("treats a missing or unknown role as having no permissions", () => {
        expect(hasPermission(undefined, "sales.view")).toBe(false);
        expect(hasPermission(null, "sales.view")).toBe(false);
        expect(hasPermission("superuser" as Role, "sales.view")).toBe(false);
        expect(canSeeCosts("superuser" as Role)).toBe(false);
    });

    it("recognises the four roles only", () => {
        for (const role of ROLES) expect(isRole(role)).toBe(true);
        for (const value of ["superuser", "Admin", "", " admin", null, undefined, 1, ["admin"], "toString"]) expect(isRole(value)).toBe(false);
    });

    it("shows costs to those who see reports or keep the product list", () => {
        expect(ROLES.filter((role) => canSeeCosts(role))).toEqual(["admin", "owner", "manager"]);
    });

    it("names and describes every role distinctly", () => {
        const labels = ROLES.map((role) => ROLE_INFO[role].label);
        expect(new Set(labels).size).toBe(ROLES.length);
        for (const role of ROLES) expect(ROLE_INFO[role].description.length).toBeGreaterThan(10);
        expect(ROLE_INFO.admin.label).toBe("Administrator");
    });

    it("sends an unknown role to the account page", () => {
        expect(homePathFor("superuser" as Role)).toBe("/account");
    });
});

describe("page rules", () => {
    it.each([
        ["/", "dashboard.view"],
        ["/pages/sales", "sales.create"],
        ["/pages/sales/invoices", "sales.view"],
        ["/pages/expenses", "expenses.create"],
        ["/pages/expenses/register", "expenses.view"],
        ["/pages/expenses/returns", "returns.manage"],
        ["/pages/stock", "stock.view"],
        ["/reports/products", "reports.view"],
        ["/admin/users", "users.manage"],
        ["/admin/activity", "activity.view"],
        ["/admin/products", "masterdata.manage"],
        ["/account", null],
        ["/forbidden", null],
        ["/pages/salesman", null],
    ])("%s needs %s", (path, permission) => {
        expect(pagePermission(path)).toBe(permission);
    });

    it("sends each role to a start page it can open", () => {
        for (const role of ROLES) {
            expect(canOpenPage(role, homePathFor(role))).toBe(true);
        }
        expect(homePathFor("staff")).toBe("/pages/sales");
        expect(homePathFor("manager")).toBe("/");
    });
});
