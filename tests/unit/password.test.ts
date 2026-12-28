import { randomBytes, scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateTemporaryPassword, hashPassword, passwordProblem, verifyPassword } from "@/app/lib/password";

describe("password hashing", () => {
    it("verifies the right password and rejects others", async () => {
        const hash = await hashPassword("Coconut-2026");
        expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[\w-]+\$[\w-]+$/);
        expect(await verifyPassword("Coconut-2026", hash)).toBe(true);
        expect(await verifyPassword("coconut-2026", hash)).toBe(false);
        expect(await verifyPassword("", hash)).toBe(false);
    });

    it("salts every hash, so equal passwords look different", async () => {
        expect(await hashPassword("same-pass1")).not.toBe(await hashPassword("same-pass1"));
    });

    it.each([null, undefined, "", "plain-text", "scrypt$1$2$3"])("rejects a missing or malformed stored hash %j", async (stored) => {
        expect(await verifyPassword("anything1", stored)).toBe(false);
    });

    it("rejects a six-part hash from another algorithm", async () => {
        expect(await verifyPassword("anything1", "bcrypt$16384$8$1$c2FsdA$a2V5")).toBe(false);
    });

    it("checks a hash made with other scrypt parameters, as stored in the hash", async () => {
        const salt = randomBytes(16);
        const key = scryptSync("Coconut-2026".normalize("NFKC"), salt, 64, { N: 1024, r: 8, p: 1 });
        const stored = ["scrypt", 1024, 8, 1, salt.toString("base64url"), key.toString("base64url")].join("$");
        expect(await verifyPassword("Coconut-2026", stored)).toBe(true);
        expect(await verifyPassword("Coconut-2027", stored)).toBe(false);
    });

    it("treats look-alike Unicode forms of a password as the same password", async () => {
        // "ﬁ" (one ligature character) normalises to "fi" under NFKC
        const hash = await hashPassword("ﬁsh-curry-42");
        expect(await verifyPassword("fish-curry-42", hash)).toBe(true);
    });

    // The key length comes from the stored hash, so a hash whose key part is empty compares two empty keys:
    // any password is accepted. The app never writes such a hash, but a damaged row or a bad import could.
    it.fails("KNOWN DEFECT: rejects every password when the stored hash has no key", async () => {
        const [algorithm, n, r, p, salt] = (await hashPassword("Coconut-2026")).split("$");
        expect(await verifyPassword("not-the-password", [algorithm, n, r, p, salt, ""].join("$"))).toBe(false);
    });

    // A damaged hash with non-numeric parameters makes scrypt throw, which turns a sign-in into a server error
    it.fails("KNOWN DEFECT: rejects a stored hash with invalid parameters instead of throwing", async () => {
        const [, , r, p, salt, key] = (await hashPassword("Coconut-2026")).split("$");
        await expect(verifyPassword("Coconut-2026", ["scrypt", "abc", r, p, salt, key].join("$"))).resolves.toBe(false);
    });
});

describe("password rules", () => {
    it.each([
        ["short1", /at least 8/],
        ["onlyletters", /letters and numbers/],
        ["12345678", /letters and numbers/],
        ["kamal2026x", /must not contain the username/],
    ])("rejects %j", (password, message) => {
        expect(passwordProblem(password, "kamal")).toMatch(message);
    });

    it("accepts up to 200 characters and refuses more", () => {
        const longest = "a1".repeat(100);
        expect(passwordProblem(longest)).toBeNull();
        expect(passwordProblem(longest + "b")).toBe("Password is too long.");
    });

    it("accepts a reasonable password", () => {
        expect(passwordProblem("Watalappan42", "kamal")).toBeNull();
    });

    it("generates temporary passwords that meet the rules and avoid look-alike characters", () => {
        for (let i = 0; i < 50; i++) {
            const password = generateTemporaryPassword();
            expect(password).toHaveLength(12);
            expect(passwordProblem(password)).toBeNull();
            expect(password).not.toMatch(/[01lIoO]/);
        }
    });

    it("shuffles temporary passwords, so they don't always start with a letter followed by a digit", () => {
        const passwords = Array.from({ length: 200 }, () => generateTemporaryPassword());
        expect(passwords.some((p) => /^[0-9]/.test(p))).toBe(true);
        expect(passwords.some((p) => /^.[^0-9]/.test(p))).toBe(true);
    });
});
