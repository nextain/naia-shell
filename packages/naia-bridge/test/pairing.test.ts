import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PairingStore } from "../src/pairing.js";
import { DEFAULT_LEGACY_PAIRING_SCOPES } from "../src/shell-tools-contract.js";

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

	it("stores newly issued tokens and active pairing codes with sha512 (v3) by default and preserves 0o700 dir mode", async () => {
		const nestedStateDir = path.join(stateDir, "nested-state");
		const store = await PairingStore.create({ stateDir: nestedStateDir });
		const { code } = store.generateCode();

		const activeHash = store.getActiveCodeHashHex();
		expect(activeHash).toMatch(/^[0-9a-f]{128}$/);
		expect(activeHash).toBe(crypto.createHash("sha512").update(code, "utf8").digest("hex"));

		const exchanged = await store.exchangeCode(code, "127.0.0.1");
		expect(exchanged.ok).toBe(true);
		if (!exchanged.ok) return;

		const dirStat = await fs.stat(nestedStateDir);
		expect(dirStat.mode & 0o777).toBe(0o700);

		const stateFile = path.join(nestedStateDir, "pairings.json");
		const persisted = JSON.parse(await fs.readFile(stateFile, "utf8")) as {
			version: number;
			hashAlg: string;
			tokens: Array<{ tokenId: string; tokenHashHex: string; hashAlg?: string }>;
		};
		expect(persisted.version).toBe(3);
		expect(persisted.hashAlg).toBe("sha512");
		expect(persisted.tokens).toHaveLength(1);
		expect(persisted.tokens[0].hashAlg).toBe("sha512");
		expect(persisted.tokens[0].tokenHashHex).toMatch(/^[0-9a-f]{128}$/);
		expect(persisted.tokens[0].tokenHashHex).toBe(
			crypto.createHash("sha512").update(exchanged.token, "utf8").digest("hex"),
		);

		const reloaded = await PairingStore.create({ stateDir: nestedStateDir });
		expect(reloaded.verifyToken(exchanged.token)).toEqual({
			valid: true,
			tokenId: exchanged.tokenId,
			scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
		});
	});

	it("loads and verifies legacy v1 sha256 persisted tokens and preserves them alongside new sha512 tokens", async () => {
		const now = 1_700_000_000_000;
		const legacyToken = "legacy-sha256-session-token-0123456789abcdef";
		const legacyHash = crypto.createHash("sha256").update(legacyToken, "utf8").digest("hex");
		const stateFile = path.join(stateDir, "pairings.json");

		await fs.writeFile(
			stateFile,
			JSON.stringify({
				version: 1,
				hashAlg: "sha256",
				tokens: [
					{
						tokenId: "tok-legacy-1",
						tokenHashHex: legacyHash,
						createdAt: now - 1000,
						expiresAt: now + 60_000,
					},
				],
			}),
			{ encoding: "utf8", mode: 0o600 },
		);

		const store = await PairingStore.create({ stateDir, now: () => now });
		expect(store.pairedCount()).toBe(1);
		expect(store.verifyToken(legacyToken)).toEqual({
			valid: true,
			tokenId: "tok-legacy-1",
			scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
		});

		// Issuing a new sha512 token must preserve the legacy sha256 token until expiry
		const { code } = store.generateCode();
		const next = await store.exchangeCode(code, "127.0.0.1");
		expect(next.ok).toBe(true);
		if (!next.ok) return;

		const reloaded = await PairingStore.create({ stateDir, now: () => now });
		expect(reloaded.pairedCount()).toBe(2);
		expect(reloaded.verifyToken(legacyToken)).toEqual({
			valid: true,
			tokenId: "tok-legacy-1",
			scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
		});
		expect(reloaded.verifyToken(next.token)).toEqual({
			valid: true,
			tokenId: next.tokenId,
			scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
		});

		// Revoking the legacy sha256 token works and leaves the sha512 token intact
		expect(await reloaded.revokeToken(legacyToken)).toBe(true);
		expect(reloaded.verifyToken(legacyToken).valid).toBe(false);
		expect(reloaded.verifyToken(next.token).valid).toBe(true);
	});

	it("loads v2 sha512 tokens with legacy scopes and no invoke privilege", async () => {
		const token = "legacy-v2-token-0123456789abcdef";
		await fs.writeFile(path.join(stateDir, "pairings.json"), JSON.stringify({
			version: 2, hashAlg: "sha512", tokens: [{ tokenId: "v2", tokenHashHex: crypto.createHash("sha512").update(token).digest("hex"), createdAt: 1, expiresAt: 100_000 }],
		}));
		const store = await PairingStore.create({ stateDir, now: () => 2 });
		expect(store.verifyToken(token)).toEqual({ valid: true, tokenId: "v2", scopes: DEFAULT_LEGACY_PAIRING_SCOPES });
		expect(store.verifyToken(token).scopes).not.toContain("shell_tools:invoke");
	});

	it("fails closed on disallowed hashAlg (md5, sha1, none) or hash-length mismatch when loading state file", async () => {
		const now = 1_700_000_000_000;
		const token = "downgrade-probe-token-abcdef";
		const stateFile = path.join(stateDir, "pairings.json");

		const badCases: Array<{
			hashAlg: unknown;
			tokenHashHex: string;
			version?: number;
		}> = [
			{
				version: 2,
				hashAlg: "md5",
				tokenHashHex: crypto.createHash("md5").update(token, "utf8").digest("hex"),
			},
			{
				version: 2,
				hashAlg: "sha1",
				tokenHashHex: crypto.createHash("sha1").update(token, "utf8").digest("hex"),
			},
			{
				version: 2,
				hashAlg: "none",
				tokenHashHex: token,
			},
			{
				version: 1,
				hashAlg: undefined,
				tokenHashHex: crypto.createHash("sha256").update(token, "utf8").digest("hex"),
			},
			{
				// Declared sha512 but 64-hex (sha256 length) hash -> mismatch must fail closed
				version: 2,
				hashAlg: "sha512",
				tokenHashHex: crypto.createHash("sha256").update(token, "utf8").digest("hex"),
			},
		];

		for (const bad of badCases) {
			await fs.writeFile(
				stateFile,
				JSON.stringify({
					version: bad.version ?? 2,
					...(bad.hashAlg !== undefined ? { hashAlg: bad.hashAlg } : {}),
					tokens: [
						{
							tokenId: "tok-bad",
							tokenHashHex: bad.tokenHashHex,
							createdAt: now - 1000,
							expiresAt: now + 60_000,
						},
					],
				}),
				{ encoding: "utf8", mode: 0o600 },
			);
			const store = await PairingStore.create({ stateDir, now: () => now });
			expect(store.pairedCount()).toBe(0);
			expect(store.verifyToken(token).valid).toBe(false);
		}

		// Per-record disallowed hashAlg inside a valid v2 sha512 file must also be rejected
		await fs.writeFile(
			stateFile,
			JSON.stringify({
				version: 2,
				hashAlg: "sha512",
				tokens: [
					{
						tokenId: "tok-bad-record",
						hashAlg: "sha1",
						tokenHashHex: crypto.createHash("sha1").update(token, "utf8").digest("hex"),
						createdAt: now - 1000,
						expiresAt: now + 60_000,
					},
				],
			}),
			{ encoding: "utf8", mode: 0o600 },
		);
		const perRecordStore = await PairingStore.create({ stateDir, now: () => now });
		expect(perRecordStore.pairedCount()).toBe(0);
		expect(perRecordStore.verifyToken(token).valid).toBe(false);
	});

	it("sanitizes paired deviceName identically to display-name sanitizer in exchangeCode, load, and listDevices()", async () => {
		const now = 1_700_000_000_000;
		const store = await PairingStore.create({
			stateDir,
			now: () => now,
			rateLimitMaxPerIp: 100,
		});

		const vectors: ReadonlyArray<readonly [string, string | undefined]> = [
			["Office token=demo-value", "Office token=[REDACTED]"],
			["Office password=s3cr3t", "Office password=[REDACTED]"],
			["Office api_key=abc12345", "Office api_key=[REDACTED]"],
			["Office cookie: sid=1", "Office cookie: [REDACTED]"],
			["Office x-naia-sig: deadbeef", "Office x-naia-sig: [REDACTED]"],
			["Office AIzaSyA12345678901234567890", "Office [REDACTED_KEY]"],
			["Office2:3940", "Office2"],
			["Office :9", "Office"],
			["Studio ssh://relay.example.test", "Studio"],
			["Office https://[::1]:3940/v1", "Office"],
			["Office (https://[::1]:3940/v1)", "Office"],
			["Office [https://[::1]:3940/v1]", "Office"],
			["Office https://[::1]:3940/v1?token=[REDACTED]", "Office"],
			["Office [https://[::1]:3940/v1?token=[REDACTED]", "Office"],
			["Office [https://[::1]:3940/v1?token=[REDACTED]]", "Office"],
			[
				'Office {"url":"https://[::1]:3940/v1?token=[REDACTED]","password":"my secret"}',
				'Office {"url":" ","password":[REDACTED]}',
			],
			["Officebr_abcdefghijklmnop", "Office"],
			["Office /home/alice/work", "Office"],
			["Office C:\\Users\\alice\\work", "Office"],
			["Office Bearer secret-tok-123", undefined],
			['Office {"password":"s3cr3t"}', 'Office {"password":[REDACTED]}'],
			['Office password="my secret"', "Office password=[REDACTED]"],
			["Office password='my secret'", "Office password=[REDACTED]"],
			['Office {"token": "abc def"}', 'Office {"token": [REDACTED]}'],
			['Office {"authorization":"Basic dXNlcjpwYXNz"}', 'Office {"authorization":[REDACTED]}'],
			['Office {"cookie":"sid=abc; path=/"}', 'Office {"cookie":[REDACTED]}'],
			["Office token=[REDACTED]", "Office token=[REDACTED]"],
			[
				'Office {"url":"https://example.com","password":"my secret"}',
				'Office {"url":" ","password":[REDACTED]}',
			],
			[
				'Office {url:https://example.com,password:"my secret"}',
				"Office {url: ,password:[REDACTED]}",
			],
			[
				'Office {"path":"/home/alice/work","password":"my secret"}',
				'Office {"path": ,"password":[REDACTED]}',
			],
			['Office {"accountToken":"demo-value"}', 'Office {"accountToken":[REDACTED]}'],
			['Office {"client_secret":"demo-value"}', 'Office {"client_secret":[REDACTED]}'],
			['Office {"pairingCode":"123456"}', 'Office {"pairingCode":[REDACTED]}'],
			['Office cookie="sid=1"', "Office cookie=[REDACTED]"],
			['Office authorization="Basic xyz"', "Office authorization=[REDACTED]"],
			["Office authorization: Basic dXNlcjpwYXNz", "Office authorization: [REDACTED]"],
			["Office authorization: [REDACTED]", "Office authorization: [REDACTED]"],
			["Office cookie: sid=1; theme=dark", "Office cookie: [REDACTED]"],
			["Office cookie: [REDACTED]", "Office cookie: [REDACTED]"],
			[`Office ${["C:", "Users", "Alice Smith", "work"].join("\\")}`, "Office"],
			[`Office "${["C:", "Users", "Alice Smith", "work"].join("\\")}"`, "Office"],
			[
				'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
				'Office {"path": ,"accountToken":[REDACTED]}',
			],
			[
				'Office cookie=sid=1, accountToken="demo-value"',
				"Office cookie=[REDACTED], accountToken=[REDACTED]",
			],
			['Office cookie=sid=1 accountToken="demo-value"', "Office cookie=[REDACTED]"],
			[`Office "/home/O'Connor Smith/work"`, "Office"],
			["Office /home/O'Connor Smith/work", "Office"],
			[`Office '${["C:", "Users", 'O"Connor', "work"].join("\\")}'`, "Office"],
			[
				`Office {"path":"/home/O'Connor Smith/work","accountToken":"demo-value"}`,
				'Office {"path": ,"accountToken":[REDACTED]}',
			],
			['Office cookie: sid="abc"; theme=dark', "Office cookie: [REDACTED]"],
			['Office cookie: sid="abc, def"; theme=dark', "Office cookie: [REDACTED]"],
			['Office cookie: sid="supersecret"; session=othersecret', "Office cookie: [REDACTED]"],
			[
				'Office cookie: sid="cookie-val-alpha, part2"; session=othersecret',
				"Office cookie: [REDACTED]",
			],
			['Office cookie: sid="unclosed secret', "Office cookie: [REDACTED]"],
			[
				'Office authorization: Digest username="alice", response="supersecret"',
				"Office authorization: [REDACTED]",
			],
			[
				'Office authorization: Digest username="alice", accountToken="demo-value"',
				"Office authorization: [REDACTED], accountToken=[REDACTED]",
			],
			[
				'Office {"cookie":"sid=1","password":"my secret"}',
				'Office {"cookie":[REDACTED],"password":[REDACTED]}',
			],
			[`Office ${["C:", "Users", "Smith, Alice", "work"].join("\\")}`, "Office"],
			[`Office ${["C:", "Users", "Alice (Work)", "projects"].join("\\")}`, "Office"],
			["Office /home/Alice Smith (Work)/projects", "Office"],
			[`Office (${["C:", "Users", "Alice (Work)", "projects"].join("\\")})`, "Office"],
			[
				`Office {"path":${["C:", "Users", "Smith, Alice", "work"].join("\\")},"accountToken":"demo-value"}`,
				'Office {"path": ,"accountToken":[REDACTED]}',
			],
			["Office authHeader: Basic demo-value", "Office authHeader: [REDACTED]"],
			[
				"Office authorizationHeader: Basic demo-value",
				"Office authorizationHeader: [REDACTED]",
			],
			[
				"Office sessionCookie: sid=first; session=demo-value",
				"Office sessionCookie: [REDACTED]",
			],
			[
				`Office ${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")}`,
				"Office",
			],
			[
				`Office ${["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/")}`,
				"Office",
			],
			[
				`Office {"path":"${["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/")}","accountToken":"demo-value"}`,
				'Office {"path": ,"accountToken":[REDACTED]}',
			],
			[
				`Office {"path":${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")},"accountToken":"demo-value"}`,
				'Office {"path": ,"accountToken":[REDACTED]}',
			],
		];

		const expectedByTokenId = new Map<string, string | undefined>();
		for (let i = 0; i < vectors.length; i++) {
			const [rawName, expected] = vectors[i];
			const { code } = store.generateCode();
			const res = await store.exchangeCode(code, `127.0.0.${i + 1}`, DEFAULT_LEGACY_PAIRING_SCOPES, {
				deviceName: rawName,
				platform: "pc",
			});
			expect(res.ok).toBe(true);
			if (!res.ok) continue;
			expectedByTokenId.set(res.tokenId, expected);
			const listed = store.listDevices().find((d) => d.tokenId === res.tokenId);
			expect(listed?.deviceName, `raw=${rawName}`).toBe(expected);
		}
		expect(expectedByTokenId.size).toBe(vectors.length);

		// Verify raw pairings.json on disk contains exact sanitized deviceNames and ZERO unredacted credentials or spaced OS paths
		const rawPersistedJson = await fs.readFile(path.join(stateDir, "pairings.json"), "utf8");
		const parsedPersisted = JSON.parse(rawPersistedJson) as {
			tokens: Array<{ tokenId: string; deviceName?: string }>;
		};
		expect(parsedPersisted.tokens.length).toBe(vectors.length);
		for (const [tokenId, expected] of expectedByTokenId) {
			const persistedToken = parsedPersisted.tokens.find((t) => t.tokenId === tokenId);
			expect(persistedToken, `persisted tokenId=${tokenId}`).toBeDefined();
			expect(persistedToken?.deviceName, `persisted tokenId=${tokenId}`).toBe(expected);
		}
		expect(rawPersistedJson).not.toContain("supersecret");
		expect(rawPersistedJson).not.toContain("othersecret");
		expect(rawPersistedJson).not.toContain("cookie-val-alpha");
		expect(rawPersistedJson).not.toContain("part2");
		expect(rawPersistedJson).not.toContain("demo-value");
		expect(rawPersistedJson).not.toContain("sid=1");
		expect(rawPersistedJson).not.toContain("Basic xyz");
		expect(rawPersistedJson).not.toContain("dXNlcjpwYXNz");
		expect(rawPersistedJson).not.toContain("Alice");
		expect(rawPersistedJson).not.toContain("Smith");
		expect(rawPersistedJson).not.toContain("(Work)");
		expect(rawPersistedJson).not.toContain("projects");
		expect(rawPersistedJson).not.toContain("{EU}");
		expect(rawPersistedJson).not.toContain("HQ");
		expect(rawPersistedJson).not.toContain("sid=first");
		expect(rawPersistedJson).not.toContain("O'Connor");
		expect(rawPersistedJson).not.toContain("Connor");
		expect(rawPersistedJson).not.toContain("unclosed secret");
		expect(rawPersistedJson).not.toContain("theme=dark");
		expect(rawPersistedJson).not.toContain('username="alice"');
		const persistedDeviceNames = parsedPersisted.tokens.map((t) => t.deviceName ?? "").join("\n");
		expect(persistedDeviceNames).not.toContain("123456");
		expect(persistedDeviceNames).not.toContain("abc");
		expect(persistedDeviceNames).not.toContain("abc, def");

		const reloadedClean = await PairingStore.create({ stateDir, now: () => now });
		const reloadedDevices = reloadedClean.listDevices();
		expect(reloadedDevices.length).toBe(vectors.length);
		for (const [tokenId, expected] of expectedByTokenId) {
			const reloadedDevice = reloadedDevices.find((d) => d.tokenId === tokenId);
			expect(reloadedDevice, `reloaded tokenId=${tokenId}`).toBeDefined();
			expect(reloadedDevice?.deviceName, `reloaded tokenId=${tokenId}`).toBe(expected);
		}

		// Also verify persisted dirty names in pairings.json are sanitized on reload + listDevices()
		const persistedDir = path.join(stateDir, "persisted-dirty");
		await fs.mkdir(persistedDir, { recursive: true });
		const dummyHash = crypto.createHash("sha512").update("persisted-tok-1", "utf8").digest("hex");
		await fs.writeFile(
			path.join(persistedDir, "pairings.json"),
			JSON.stringify({
				version: 3,
				hashAlg: "sha512",
				tokens: [
					{
						tokenId: "tok_dirty_1",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office token=demo-value",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_2",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Officebr_abcdefghijklmnop",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_3",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: 'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_4",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office ${["C:", "Users", "Alice Smith", "work"].join("\\")}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_5",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: 'Office cookie=sid=1, accountToken="demo-value"',
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_6",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office "/home/O'Connor Smith/work"`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_7",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office /home/O'Connor Smith/work",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_8",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office '${["C:", "Users", 'O"Connor', "work"].join("\\")}'`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_9",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: 'Office cookie: sid="abc"; theme=dark',
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_10",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName:
							'Office authorization: Digest username="alice", response="supersecret"',
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_11",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName:
							'Office authorization: Digest username="alice", accountToken="demo-value"',
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_12",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office ${["C:", "Users", "Smith, Alice", "work"].join("\\")}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_13",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office ${["C:", "Users", "Alice (Work)", "projects"].join("\\")}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_14",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office /home/Alice Smith (Work)/projects",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_15",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office (${["C:", "Users", "Alice (Work)", "projects"].join("\\")})`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_16",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office {"path":${["C:", "Users", "Smith, Alice", "work"].join("\\")},"accountToken":"demo-value"}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_17",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office authHeader: Basic demo-value",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_18",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office authorizationHeader: Basic demo-value",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_19",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: "Office sessionCookie: sid=first; session=demo-value",
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_20",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office ${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_21",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office ${["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/")}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_22",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office {"path":"${["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/")}","accountToken":"demo-value"}`,
						platform: "pc",
					},
					{
						tokenId: "tok_dirty_23",
						tokenHashHex: dummyHash,
						hashAlg: "sha512",
						createdAt: now - 1000,
						expiresAt: now + 60_000,
						scopes: DEFAULT_LEGACY_PAIRING_SCOPES,
						deviceName: `Office {"path":${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")},"accountToken":"demo-value"}`,
						platform: "pc",
					},
				],
			}),
			{ encoding: "utf8", mode: 0o600 },
		);
		const reloaded = await PairingStore.create({ stateDir: persistedDir, now: () => now });
		expect(reloaded.listDevices().map((d) => [d.tokenId, d.deviceName])).toEqual([
			["tok_dirty_1", "Office token=[REDACTED]"],
			["tok_dirty_2", "Office"],
			["tok_dirty_3", 'Office {"path": ,"accountToken":[REDACTED]}'],
			["tok_dirty_4", "Office"],
			["tok_dirty_5", "Office cookie=[REDACTED], accountToken=[REDACTED]"],
			["tok_dirty_6", "Office"],
			["tok_dirty_7", "Office"],
			["tok_dirty_8", "Office"],
			["tok_dirty_9", "Office cookie: [REDACTED]"],
			["tok_dirty_10", "Office authorization: [REDACTED]"],
			["tok_dirty_11", "Office authorization: [REDACTED], accountToken=[REDACTED]"],
			["tok_dirty_12", "Office"],
			["tok_dirty_13", "Office"],
			["tok_dirty_14", "Office"],
			["tok_dirty_15", "Office"],
			["tok_dirty_16", 'Office {"path": ,"accountToken":[REDACTED]}'],
			["tok_dirty_17", "Office authHeader: [REDACTED]"],
			["tok_dirty_18", "Office authorizationHeader: [REDACTED]"],
			["tok_dirty_19", "Office sessionCookie: [REDACTED]"],
			["tok_dirty_20", "Office"],
			["tok_dirty_21", "Office"],
			["tok_dirty_22", 'Office {"path": ,"accountToken":[REDACTED]}'],
			["tok_dirty_23", 'Office {"path": ,"accountToken":[REDACTED]}'],
		]);
	});
});
