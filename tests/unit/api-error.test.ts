import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    DATABASE_OUTDATED_MESSAGE,
    DATABASE_UNAVAILABLE_MESSAGE,
    RequestError,
    databaseProblem,
    readErrorJson,
    readJson,
    toErrorResponse,
    toReadErrorResponse,
    writeErrorJson,
} from "@/app/lib/api-error";

// Errors as the mysql2 driver raises them: a message plus a string `code`
const driverError = (code: string, message = `${code}: details`) => Object.assign(new Error(message), { code });
// Query failures reach the routes wrapped by Drizzle, with the driver error as the cause
const queryError = (code: string) => new DrizzleQueryError("insert into `expenses` ...", [1, 2], driverError(code));

describe("toErrorResponse", () => {
    it("shows validation errors to the user as 400", () => {
        expect(toErrorResponse(new Error("Customer name is required."))).toEqual({ message: "Customer name is required.", status: 400 });
    });

    it("hides query failures (which contain SQL) behind a generic 500", () => {
        const error = new DrizzleQueryError("insert into `sales` ...", [1, 2], new Error("Data too long"));
        expect(toErrorResponse(error)).toEqual({ message: "A database error occurred. Please try again.", status: 500 });
    });

    it("hides other driver errors (which carry a code) behind a generic 500", () => {
        expect(toErrorResponse(queryError("ER_DATA_TOO_LONG"))).toEqual({ message: "A database error occurred. Please try again.", status: 500 });
        expect(toErrorResponse(driverError("ER_LOCK_DEADLOCK"))).toEqual({ message: "A database error occurred. Please try again.", status: 500 });
    });

    it("says the database can't be reached when the server is down, without leaking its address", () => {
        // Starting a transaction raises the pool's error directly; a plain query raises it wrapped by Drizzle
        const direct = driverError("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:3306");
        for (const error of [direct, queryError("ECONNREFUSED")]) {
            expect(toErrorResponse(error)).toEqual({ message: DATABASE_UNAVAILABLE_MESSAGE, status: 503 });
        }
        expect(toErrorResponse(direct).message).not.toContain("127.0.0.1");
    });

    it.each(["ENOTFOUND", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST", "ER_ACCESS_DENIED_ERROR", "ER_BAD_DB_ERROR"])(
        "treats %s as the database being unavailable",
        (code) => {
            expect(toErrorResponse(queryError(code))).toEqual({ message: DATABASE_UNAVAILABLE_MESSAGE, status: 503 });
        }
    );

    it.each(["ER_BAD_FIELD_ERROR", "ER_NO_SUCH_TABLE"])("asks for the migration when a column or table is missing (%s)", (code) => {
        expect(toErrorResponse(queryError(code))).toEqual({ message: DATABASE_OUTDATED_MESSAGE, status: 500 });
    });

    it("handles non-Error values", () => {
        expect(toErrorResponse("boom")).toEqual({ message: "Unknown error", status: 400 });
    });
});

describe("toErrorResponse edge cases", () => {
    it("keeps the status a RequestError asks for", () => {
        expect(toErrorResponse(new RequestError("Sale #9 not found.", 404))).toEqual({ message: "Sale #9 not found.", status: 404 });
        expect(toErrorResponse(new RequestError("Sale #9 is already void.", 409))).toEqual({ message: "Sale #9 is already void.", status: 409 });
    });

    it.each(["ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ER_CON_COUNT_ERROR"])("treats %s as the database being unavailable", (code) => {
        expect(toErrorResponse(driverError(code))).toEqual({ message: DATABASE_UNAVAILABLE_MESSAGE, status: 503 });
    });

    it("explains both database problems in words", () => {
        expect(DATABASE_UNAVAILABLE_MESSAGE).toMatch(/connect to the database/);
        expect(DATABASE_OUTDATED_MESSAGE).toMatch(/migration/);
    });

    it("only treats a string error code as a driver error", () => {
        expect(toErrorResponse(Object.assign(new Error("Bad input"), { code: 1064 }))).toEqual({ message: "Bad input", status: 400 });
        expect(databaseProblem(Object.assign(new Error("x"), { code: 1045 }))).toBeNull();
    });

    it("copes with errors that are not objects", () => {
        expect(databaseProblem(undefined)).toBeNull();
        expect(databaseProblem(null)).toBeNull();
        expect(toErrorResponse(undefined)).toEqual({ message: "Unknown error", status: 400 });
    });

    // A bug in a service (a TypeError, say) is answered as a 400 "your request was wrong", with its internal
    // message shown to the user. No service throws plain Errors for validation any more (they use RequestError),
    // so unexpected errors could be hidden behind a 500 like toReadErrorResponse does.
    it.fails("KNOWN DEFECT: hides unexpected programming errors behind a generic 500", () => {
        expect(toErrorResponse(new TypeError("Cannot read properties of undefined (reading 'quantity')"))).toEqual({
            message: "Internal Server Error",
            status: 500,
        });
    });
});

describe("readJson", () => {
    const request = (body: string) => new Request("http://localhost/api/x", { method: "POST", body });

    it("returns a JSON object", async () => {
        expect(await readJson(request('{"a":1}'))).toEqual({ a: 1 });
    });

    it.each(["not json", "", "[]", "[1,2]", "null", "5", '"text"', "true"])("rejects the body %j", async (body) => {
        await expect(readJson(request(body))).rejects.toThrow("The request body must be a JSON object.");
        await expect(readJson(request(body))).rejects.toBeInstanceOf(RequestError);
    });
});

describe("error response bodies", () => {
    beforeEach(() => {
        vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it("answers writes with { success: false, message, error }", async () => {
        const response = writeErrorJson(new RequestError("Quantity must be greater than 0."), "Failed to save");
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ success: false, message: "Quantity must be greater than 0.", error: "Quantity must be greater than 0." });
        expect(console.error).toHaveBeenCalledWith("Failed to save", expect.any(RequestError));
    });

    it("answers reads with { error } and is never cached", async () => {
        const response = readErrorJson(queryError("ER_PARSE_ERROR"), "Failed to load");
        expect(response.status).toBe(500);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ error: "Internal Server Error" });
    });

    it("keeps the status of a RequestError on reads", async () => {
        const response = readErrorJson(new RequestError("Invalid parameter: page must be a positive integer", 400), "Failed to load");
        expect(response.status).toBe(400);
        expect(toReadErrorResponse(new RequestError("Not found", 404))).toEqual({ message: "Not found", status: 404 });
    });
});

describe("toReadErrorResponse", () => {
    it("explains an unreachable or out-of-date database", () => {
        expect(toReadErrorResponse(queryError("ECONNREFUSED"))).toEqual({ message: DATABASE_UNAVAILABLE_MESSAGE, status: 503 });
        expect(toReadErrorResponse(queryError("ER_NO_SUCH_TABLE"))).toEqual({ message: DATABASE_OUTDATED_MESSAGE, status: 500 });
    });

    it("never shows other errors' messages, since a failed read is a server fault", () => {
        expect(toReadErrorResponse(new TypeError("Cannot read properties of undefined"))).toEqual({ message: "Internal Server Error", status: 500 });
        expect(toReadErrorResponse(queryError("ER_PARSE_ERROR"))).toEqual({ message: "Internal Server Error", status: 500 });
    });
});
