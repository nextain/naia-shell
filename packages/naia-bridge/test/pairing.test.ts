import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PairingStore } from "../src/pairing.js";

describe("PairingStore [H3]", () => {
	let stateDir: string;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-pair-"));
	});

	afterEach(async () => {
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("consumes a 6-digit pairing code on first exchange and rejects reuse", async () => {
		const store = await PairingStore.create({ stateDir });
		const { code } = store.generateCode();
		expect(code).toMatch(/^\d{6}$/);

		const first = await store.exchangeCode(code, "127.0.0.1");
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.token.length).toBeGreaterThanOrEqual(32);
		expect(store.verifyToken(first.token).valid).toBe(true);

		const reuse = await store.exchangeCode(code, "127.0.0.1");
		expect(reuse.ok).toBe(false);
		if (!reuse.ok) {
			expect(reuse.code).toBe("no_active_code");
		}
	});

	it("expires pairing code after 10-minute TTL", async () => {
		let now = 1_700_000_000_000;
		const store = await PairingStore.create({ stateDir, now: () => now });
		const { code } = store.generateCode();

		now += 10 * 60 * 1000 + 1;
		const res = await store.exchangeCode(code, "127.0.0.1");
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.code).toBe("code_expired");
		}
	});

	it("immediately invalidates the active code after 5 failed attempts (lockout)", async () => {
		const store = await PairingStore.create({
			stateDir,
			rateLimitMaxPerIp: 20, // isolate lockout from per-IP rate limit
		});
		const { code } = store.generateCode();
		const wrong = code === "000000" ? "111111" : "000000";

		for (let i = 0; i < 4; i++) {
			const res = await store.exchangeCode(wrong, `127.0.0.${i + 1}`);
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.code).toBe("invalid_code");
		}

		// 5th failure triggers immediate lockout
		const fifth = await store.exchangeCode(wrong, "127.0.0.9");
		expect(fifth.ok).toBe(false);
		if (!fifth.ok) expect(fifth.code).toBe("code_locked_out");
		expect(store.hasActiveCode()).toBe(false);

		// Even the originally valid code is now rejected
		const afterLock = await store.exchangeCode(code, "127.0.0.10");
		expect(afterLock.ok).toBe(false);
		if (!afterLock.ok) expect(afterLock.code).toBe("no_active_code");
	});

	it("enforces 5 attempts per minute per IP rate limit", async () => {
		let now = 1_700_000_000_000;
		const store = await PairingStore.create({
			stateDir,
			now: () => now,
			maxFailedAttempts: 100, // isolate rate limit from lockout
		});
		const { code } = store.generateCode();
		const wrong = code === "000000" ? "111111" : "000000";

		for (let i = 0; i < 5; i++) {
			const res = await store.exchangeCode(wrong, "127.0.0.1");
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.code).toBe("invalid_code");
		}

		const sixth = await store.exchangeCode(code, "127.0.0.1");
		expect(sixth.ok).toBe(false);
		if (!sixth.ok) {
			expect(sixth.status).toBe(429);
			expect(sixth.code).toBe("rate_limited");
		}

		// After 60s window passes, allowed again
		now += 60_001;
		const recovered = await store.exchangeCode(code, "127.0.0.1");
		expect(recovered.ok).toBe(true);
	});

	it("revokes bearer token immediately and never stores plaintext token or code in 0o600 state file", async () => {
		const store = await PairingStore.create({ stateDir });
		const { code } = store.generateCode();
		const exchanged = await store.exchangeCode(code, "127.0.0.1");
		expect(exchanged.ok).toBe(true);
		if (!exchanged.ok) return;

		const stateFile = path.join(stateDir, "pairings.json");
		const stat = await fs.stat(stateFile);
		expect(stat.mode & 0o777).toBe(0o600);

		const raw = await fs.readFile(stateFile, "utf8");
		expect(raw).not.toContain(exchanged.token);
		expect(raw).not.toContain(code);

		// Reloading from disk preserves hashed token verification
		const reloaded = await PairingStore.create({ stateDir });
		expect(reloaded.verifyToken(exchanged.token).valid).toBe(true);

		// Revoke invalidates token
		const revoked = await reloaded.revokeToken(exchanged.token);
		expect(revoked).toBe(true);
		expect(reloaded.verifyToken(exchanged.token).valid).toBe(false);
	});
});
