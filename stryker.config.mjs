// Mutation testing: `npx stryker run`. Stryker changes the code below one small mutation at a time (a flipped
// condition, a changed number...) and re-runs the unit tests; a mutant the tests don't notice ("survived") marks
// behaviour no test pins down. Reports go to coverage/mutation/ (git-ignored).
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
    testRunner: "vitest",
    vitest: { configFile: "tests/mutation/vitest.config.mts", related: true },
    // Pure modules that the unit tests exercise; routes and services are covered by the database-backed API tests
    mutate: [
        "proxy.ts",
        "app/lib/{api-error,csv,dates,expense-kinds,format,money,password,periods,permissions,product-order,returns,session,stock,validation}.ts",
    ],
    coverageAnalysis: "perTest",
    reporters: ["clear-text", "progress", "html", "json"],
    htmlReporter: { fileName: "coverage/mutation/mutation.html" },
    jsonReporter: { fileName: "coverage/mutation/mutation.json" },
    tempDirName: "coverage/.stryker-tmp",
    ignorePatterns: [
        "/.next", "/coverage", "/test-results", "/playwright-report", "/backups", "/e2e-output", "/scratch",
        "/.env*", "/tests/api", "/tests/e2e",
    ],
};

export default config;
