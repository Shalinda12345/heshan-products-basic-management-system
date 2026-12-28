// Vitest config used only by Stryker mutation testing (stryker.config.mjs).
// It runs the unit tests alone: the API tests wipe and re-seed a MySQL database, which is far too slow to repeat
// for every mutant. DATABASE_URL points at a port nothing listens on, so a unit test can never reach a database.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
    root,
    resolve: {
        alias: { "@": root },
    },
    test: {
        environment: "node",
        include: ["tests/unit/**/*.test.ts"],
        env: {
            DATABASE_URL: "mysql://unit@127.0.0.1:9/unit_tests_never_connect_test",
            AUTH_SECRET: "vitest-auth-secret",
            TZ: "Asia/Colombo",
        },
    },
});
