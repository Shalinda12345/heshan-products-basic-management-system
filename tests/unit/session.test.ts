import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    SESSION_COOKIE,
    SESSION_MAX_AGE_SECONDS,
    createSessionToken,
    readSessionToken,
    sessionCookieOptions,
    shouldRenewSession,
    type SessionClaims,
} from "@/app/lib/session";

const claims: SessionClaims = { userId: 7, version: 3, role: "manager", mustChangePassword: false };

// AUTH_SECRET is "vitest-auth-secret" (vitest.config.mts)
function sign(body: Record<string, unknown>, secret = "vitest-auth-secret") {
    const payload = `v2.${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
    return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

describe("session tokens", () => {
    it("uses the auth_token cookie with a one-hour lifetime", () => {
        expect(SESSION_COOKIE).toBe("auth_token");
        expect(SESSION_MAX_AGE_SECONDS).toBe(3600);
    });

    describe("cookie options", () => {
        afterEach(() => vi.unstubAllEnvs());

        it("keeps the cookie away from scripts and other sites, for the session's lifetime", () => {
            expect(sessionCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 3600 });
        });

        it("sends the cookie over HTTPS only in production", () => {
            vi.stubEnv("NODE_ENV", "production");
            expect(sessionCookieOptions().secure).toBe(true);
            // Plain-http dev and test servers must still be able to sign in
            vi.stubEnv("NODE_ENV", "development");
            expect(sessionCookieOptions().secure).toBe(false);
        });
    });

    it("carries who signed in, their session version and role", async () => {
        const session = await readSessionToken(await createSessionToken(claims));
        expect(session).toMatchObject(claims);
    });

    it("carries a pending password change", async () => {
        const session = await readSessionToken(await createSessionToken({ ...claims, mustChangePassword: true }));
        expect(session?.mustChangePassword).toBe(true);
    });

    it("expires an hour after it was issued", async () => {
        const now = Date.now();
        const session = await readSessionToken(await createSessionToken(claims, now));
        expect(session?.expiresAt).toBe(now + SESSION_MAX_AGE_SECONDS * 1000);
    });

    it("rejects an expired token", async () => {
        const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
        expect(await readSessionToken(await createSessionToken(claims, twoHoursAgo))).toBeNull();
    });

    it("rejects tokens from before user accounts (the old constant cookie and v1 tokens)", async () => {
        expect(await readSessionToken("logged_in")).toBeNull();
        const v1 = `v1.${Date.now() + 60_000}`;
        expect(await readSessionToken(`${v1}.${createHmac("sha256", "vitest-auth-secret").update(v1).digest("base64url")}`)).toBeNull();
    });

    it.each([undefined, "", "v2", "v2.abc", "v2.%%%.abc", "v2.e30.abc", "a.b.c.d"])("rejects malformed token %j", async (token) => {
        expect(await readSessionToken(token)).toBeNull();
    });

    it("rejects a token signed with a different secret", async () => {
        const forged = sign({ uid: 1, ver: 1, role: "admin", pwc: 0, exp: Date.now() + 60_000 }, "someone-elses-secret");
        expect(await readSessionToken(forged)).toBeNull();
    });

    it("rejects a token whose claims were changed after signing (e.g. promoted to admin)", async () => {
        const [version, , signature] = (await createSessionToken({ ...claims, role: "staff" })).split(".");
        const tampered = Buffer.from(JSON.stringify({ uid: 7, ver: 3, role: "admin", pwc: 0, exp: Date.now() + 60_000 })).toString("base64url");
        expect(await readSessionToken([version, tampered, signature].join("."))).toBeNull();
    });

    it.each([
        ["an unknown role", { uid: 1, ver: 1, role: "superuser", pwc: 0 }],
        ["a missing user id", { ver: 1, role: "admin", pwc: 0 }],
        ["a fractional user id", { uid: 1.5, ver: 1, role: "admin", pwc: 0 }],
        ["a missing version", { uid: 1, role: "admin", pwc: 0 }],
    ])("rejects correctly signed claims with %s", async (_label, body) => {
        expect(await readSessionToken(sign({ ...body, exp: Date.now() + 60_000 }))).toBeNull();
    });

    it("accepts a correctly signed token produced elsewhere (stable format)", async () => {
        const session = await readSessionToken(sign({ uid: 2, ver: 5, role: "owner", pwc: 0, exp: Date.now() + 60_000 }));
        expect(session).toMatchObject({ userId: 2, version: 5, role: "owner", mustChangePassword: false });
    });

    it("renews only once less than half the lifetime is left", async () => {
        const now = Date.now();
        const fresh = (await readSessionToken(await createSessionToken(claims, now)))!;
        expect(shouldRenewSession(fresh, now + 10 * 60 * 1000)).toBe(false);
        expect(shouldRenewSession(fresh, now + 40 * 60 * 1000)).toBe(true);
    });
});

describe("session token edge cases", () => {
    const signed = (version: string, body: Record<string, unknown>) => {
        const payload = `${version}.${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
        return `${payload}.${createHmac("sha256", "vitest-auth-secret").update(payload).digest("base64url")}`;
    };
    const owner = { uid: 2, ver: 5, role: "owner", pwc: 0 };

    it("rejects a valid token with an extra segment appended", async () => {
        const token = await createSessionToken(claims);
        expect(await readSessionToken(`${token}.extra`)).toBeNull();
    });

    it("rejects a correctly signed token in another format version", async () => {
        expect(await readSessionToken(signed("v3", { ...owner, exp: Date.now() + 60_000 }))).toBeNull();
        expect(await readSessionToken(signed("v2", { ...owner, exp: Date.now() + 60_000 }))).not.toBeNull();
    });

    it("rejects a signature that is not base64", async () => {
        const [version, body] = (await createSessionToken(claims)).split(".");
        expect(await readSessionToken(`${version}.${body}.%%%`)).toBeNull();
    });

    it("rejects claims that are not JSON", async () => {
        const payload = `v2.${Buffer.from("not json").toString("base64url")}`;
        const token = `${payload}.${createHmac("sha256", "vitest-auth-secret").update(payload).digest("base64url")}`;
        expect(await readSessionToken(token)).toBeNull();
    });

    it("rejects an expiry written as text", async () => {
        expect(await readSessionToken(sign({ ...owner, exp: String(Date.now() + 60_000) }))).toBeNull();
    });

    it("rejects a token at the exact moment it expires", async () => {
        const now = Date.now();
        const token = await createSessionToken(claims, now);
        const expiresAt = now + SESSION_MAX_AGE_SECONDS * 1000;
        expect(await readSessionToken(token, expiresAt - 1)).not.toBeNull();
        expect(await readSessionToken(token, expiresAt)).toBeNull();
    });

    it("renews exactly when less than half the lifetime is left", async () => {
        const now = Date.now();
        const session = (await readSessionToken(await createSessionToken(claims, now), now))!;
        const half = (SESSION_MAX_AGE_SECONDS * 1000) / 2;
        expect(shouldRenewSession(session, now + half)).toBe(false);
        expect(shouldRenewSession(session, now + half + 1)).toBe(true);
    });

    it("never puts base64 padding in a token, whatever the claims' length", async () => {
        for (let userId = 1; userId <= 40; userId++) {
            const token = await createSessionToken({ ...claims, userId: userId * 37, version: userId });
            expect(token).not.toContain("=");
            expect(await readSessionToken(token)).toMatchObject({ userId: userId * 37, version: userId });
        }
    });
});

describe("session signing key", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    // Documented trade-off (app/lib/session.ts): without AUTH_SECRET, anyone who knows DATABASE_URL can sign a
    // session for any user. Production must set AUTH_SECRET.
    it("falls back to a key derived from DATABASE_URL when AUTH_SECRET is not set", async () => {
        const url = "mysql://shop:pw@db.example:3306/shop";
        vi.stubEnv("AUTH_SECRET", "");
        vi.stubEnv("DATABASE_URL", url);
        vi.resetModules();
        const fresh = await import("@/app/lib/session");
        const forged = sign({ uid: 1, ver: 1, role: "admin", pwc: 0, exp: Date.now() + 60_000 }, `session:${url}`);
        expect(await fresh.readSessionToken(forged)).toMatchObject({ userId: 1, role: "admin" });
        expect(await fresh.readSessionToken(sign({ uid: 1, ver: 1, role: "admin", pwc: 0, exp: Date.now() + 60_000 }))).toBeNull();
    });

    it("refuses to sign sessions with neither AUTH_SECRET nor DATABASE_URL", async () => {
        vi.stubEnv("AUTH_SECRET", "");
        vi.stubEnv("DATABASE_URL", "");
        vi.resetModules();
        const fresh = await import("@/app/lib/session");
        await expect(fresh.createSessionToken(claims)).rejects.toThrow("AUTH_SECRET (or DATABASE_URL) must be set");
    });
});
