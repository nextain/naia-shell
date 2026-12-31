import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountMasterLeaseManager,
	AccountMasterRegistry,
	createRelayBridgeClient,
	createRelayServer,
	ExecutionManager,
	FileMasterEpochStore,
	generateBridgeIdentity,
	hashPairingCode,
	normalizeBridgePlatform,
	PairingStore,
	type RelayBridgeClientHandle,
	type RelayServerHandle,
	sanitizeAccountDeviceName,
	sanitizeDeviceName,
	sanitizeLocalUrls,
	signBridgeChallenge,
	StaleMasterEpochError,
} from "../src/index.js";

const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
	while (cleanup.length > 0) {
		await cleanup.pop()?.();
	}
});

async function until(fn: () => boolean, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !fn()) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	expect(fn()).toBe(true);
}

async function openRawBridgeWs(params: {
	relayUrl: string;
	accountId?: string;
	accountToken?: string;
	role?: "master" | "standby" | "auto";
	autoStandbyOnConflict?: boolean;
	deviceName?: string;
	platform?: string;
	localUrls?: string[];
	pairingCode?: string;
}): Promise<{
	ws: WebSocket;
	bridgeId: string;
	pairingCode: string;
	frames: Array<Record<string, unknown>>;
	identity: ReturnType<typeof generateBridgeIdentity>;
	registeredFrame: Record<string, unknown>;
}> {
	const identity = generateBridgeIdentity();
	const pairingCode = params.pairingCode ?? "123456";
	const ws = new WebSocket(`${params.relayUrl}/relay/bridge?bridgeId=${identity.bridgeId}`);
	cleanup.push(async () => {
		if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
			ws.close();
		}
	});
	const frames: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", (event) => {
		frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
	});
	await until(() => frames.some((f) => f.type === "bridge_challenge"));
	const challengeIdx = frames.findIndex((f) => f.type === "bridge_challenge");
	const challenge = frames.splice(challengeIdx, 1)[0] as { nonce: string; ts: number };
	ws.send(
		JSON.stringify({
			type: "bridge_register",
			bridgeId: identity.bridgeId,
			pairingCodeHash: hashPairingCode(pairingCode),
			protocolVersion: 1,
			publicKey: identity.publicKey,
			signatureAlg: identity.alg,
			nonce: challenge.nonce,
			ts: challenge.ts,
			signature: signBridgeChallenge(
				identity.privateKeyPem,
				identity.bridgeId,
				challenge.nonce,
				challenge.ts,
			),
			...(params.accountToken !== undefined
				? { accountToken: params.accountToken }
				: { accountId: params.accountId }),
			...(params.role !== undefined ? { role: params.role } : {}),
			...(params.autoStandbyOnConflict !== undefined
				? { autoStandbyOnConflict: params.autoStandbyOnConflict }
				: {}),
			...(params.deviceName !== undefined ? { deviceName: params.deviceName } : {}),
			...(params.platform !== undefined ? { platform: params.platform } : {}),
			...(params.localUrls !== undefined ? { localUrls: params.localUrls } : {}),
		}),
	);
	await until(() => frames.some((f) => f.type === "bridge_registered"));
	const regIdx = frames.findIndex((f) => f.type === "bridge_registered");
	const registeredFrame = frames.splice(regIdx, 1)[0];
	return { ws, bridgeId: identity.bridgeId, pairingCode, frames, identity, registeredFrame };
}

async function callRelayRpc(
	relay: RelayServerHandle,
	bridge: RelayBridgeClientHandle,
	code: string,
): Promise<Record<string, unknown>> {
	const ws = new WebSocket(`${relay.url}/relay/client?bridgeId=${bridge.bridgeId}`);
	cleanup.push(async () => {
		ws.close();
	});
	const messages: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", (ev) => {
		messages.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
	});
	await new Promise<void>((resolve, reject) => {
		ws.addEventListener("open", () => resolve(), { once: true });
		ws.addEventListener("error", reject, { once: true });
	});
	ws.send(JSON.stringify({ type: "client_pair", bridgeId: bridge.bridgeId, code }));
	await until(() => messages.length > 0);
	const pair = messages.shift() as { token: string };
	ws.send(
		JSON.stringify({
			type: "rpc_request",
			requestId: "req-1",
			method: "POST",
			path: "/v1/test",
			token: pair.token,
		}),
	);
	await until(() => messages.length > 0);
	return messages.shift()!;
}

describe("AccountMasterLeaseManager promote() & getLease()", () => {
	it("monotonically increments epoch on promote, emits fenced/changed/registered frames, and expires getLease()", () => {
		let mono = 1_000;
		const manager = new AccountMasterLeaseManager({
			nowMonoMs: () => mono,
			leaseTtlMs: 30_000,
		});

		expect(manager.getLease("acc-1")).toBeNull();

		const reg = manager.register({ accountId: "acc-1", bridgeId: "br_pc1111", role: "master" });
		expect(reg.ok).toBe(true);
		expect(manager.getLease("acc-1")).toEqual({
			activeBridgeId: "br_pc1111",
			masterEpoch: 1,
			remainingMs: 30_000,
			leaseTtlMs: 30_000,
		});

		mono += 5_000;
		expect(manager.getLease("acc-1")?.remainingMs).toBe(25_000);

		const promoted = manager.promote({
			accountId: "acc-1",
			bridgeId: "br_pc2222",
			heartbeatSeq: 4,
		});
		expect(promoted).toMatchObject({
			ok: true,
			previousBridgeId: "br_pc1111",
			lease: {
				accountId: "acc-1",
				activeBridgeId: "br_pc2222",
				masterEpoch: 2,
				leaseTtlMs: 30_000,
			},
			fencedFrame: {
				type: "master_fenced",
				currentEpoch: 2,
				reason: "promoted_other_master",
			},
			changedFrame: {
				type: "master_changed",
				accountId: "acc-1",
				bridgeId: "br_pc2222",
				masterEpoch: 2,
			},
			registeredFrame: {
				type: "bridge_registered",
				role: "master",
				masterEpoch: 2,
				heartbeatSeq: 4,
				leaseTtlMs: 30_000,
				serverRemainingMs: 30_000,
			},
		});

		// Old master is immediately rejected on stale epoch mutation & heartbeat
		expect(() => manager.assertMutationEpoch("acc-1", "br_pc1111", 1)).toThrow(
			StaleMasterEpochError,
		);
		expect(
			manager.heartbeat({
				accountId: "acc-1",
				bridgeId: "br_pc1111",
				masterEpoch: 1,
				heartbeatSeq: 9,
			}),
		).toEqual({
			ok: false,
			fenced: {
				type: "master_fenced",
				currentEpoch: 2,
				reason: "stale_master_epoch",
			},
		});

		// Re-promoting current master increments epoch without self-fencing
		const rePromoted = manager.promote({ accountId: "acc-1", bridgeId: "br_pc2222" });
		expect(rePromoted.lease.masterEpoch).toBe(3);
		expect(rePromoted.fencedFrame).toBeUndefined();

		// Expiry causes getLease() to return null
		mono += 30_000;
		expect(manager.getLease("acc-1")).toBeNull();
	});
});

describe("AccountMasterRegistry sanitization & ordering", () => {
	it("normalizes platform, sanitizes deviceName/localUrls, and sorts master -> online standby -> offline", () => {
		expect(normalizeBridgePlatform("win32")).toBe("windows");
		expect(normalizeBridgePlatform("darwin")).toBe("macos");
		expect(normalizeBridgePlatform("LINUX")).toBe("linux");
		expect(normalizeBridgePlatform("freebsd")).toBe("unknown");

		expect(sanitizeDeviceName("  Home-PC\x07  ", "br_fallback")).toBe("Home-PC");
		expect(sanitizeDeviceName(`${"-----BEGIN "}PRIVATE KEY-----abc`, "br_fallback")).toBe(
			"br_fallback",
		);
		expect(sanitizeDeviceName("/Users/alice/.ssh/id_ed25519", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("C:\\Users\\alice\\secret.key", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office (http://127.0.0.1:3940)", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office wss://relay.example.test", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office 127.0.0.2:3940", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office relay.example.test:3940", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office :443", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office:3940", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office [::1]:3940", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office (192.168.1.50:3940)", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Studio (br_hidden_999)", "br_fallback")).toBe("Studio");
		expect(sanitizeDeviceName("http://127.0.0.1:3940", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office Bearer [REDACTED]", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office Bearer secret-tok-123", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office Bearer\tsecret-tok-123", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office Bearer\nsecret-tok-123", "br_fallback")).toBe("br_fallback");
		expect(sanitizeDeviceName("Office token=demo-value", "br_fallback")).toBe(
			"Office token=[REDACTED]",
		);
		expect(sanitizeDeviceName("Office password=s3cr3t", "br_fallback")).toBe(
			"Office password=[REDACTED]",
		);
		expect(sanitizeDeviceName("Office api_key=abc12345", "br_fallback")).toBe(
			"Office api_key=[REDACTED]",
		);
		expect(sanitizeDeviceName("Office cookie: sid=1", "br_fallback")).toBe(
			"Office cookie: [REDACTED]",
		);
		expect(sanitizeDeviceName("Office x-naia-sig: deadbeef", "br_fallback")).toBe(
			"Office x-naia-sig: [REDACTED]",
		);
		expect(sanitizeDeviceName("Office AIzaSyA12345678901234567890", "br_fallback")).toBe(
			"Office [REDACTED_KEY]",
		);
		expect(sanitizeDeviceName("Office2:3940", "br_fallback")).toBe("Office2");
		expect(sanitizeDeviceName("Office :9", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Studio ssh://relay.example.test", "br_fallback")).toBe("Studio");
		expect(sanitizeDeviceName("Office https://[::1]:3940/v1", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office (https://[::1]:3940/v1)", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office [https://[::1]:3940/v1]", "br_fallback")).toBe("Office");
		expect(
			sanitizeDeviceName("Office https://[::1]:3940/v1?token=[REDACTED]", "br_fallback"),
		).toBe("Office");
		expect(
			sanitizeDeviceName("Office [https://[::1]:3940/v1?token=[REDACTED]", "br_fallback"),
		).toBe("Office");
		expect(
			sanitizeDeviceName("Office [https://[::1]:3940/v1?token=[REDACTED]]", "br_fallback"),
		).toBe("Office");
		expect(
			sanitizeDeviceName(
				'Office {"url":"https://[::1]:3940/v1?token=[REDACTED]","password":"my secret"}',
				"br_fallback",
			),
		).toBe('Office {"url":" ","password":[REDACTED]}');
		expect(
			sanitizeDeviceName("Officebr_abcdefghijklmnop", "br_fallback", "br_abcdefghijklmnop"),
		).toBe("Office");
		expect(sanitizeDeviceName("Officebr_abcdefghijklmnop", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office /home/alice/work", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName("Office C:\\Users\\alice\\work", "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName('Office {"password":"s3cr3t"}', "br_fallback")).toBe(
			'Office {"password":[REDACTED]}',
		);
		expect(sanitizeDeviceName('Office password="my secret"', "br_fallback")).toBe(
			"Office password=[REDACTED]",
		);
		expect(sanitizeDeviceName("Office password='my secret'", "br_fallback")).toBe(
			"Office password=[REDACTED]",
		);
		expect(sanitizeDeviceName('Office {"token": "abc def"}', "br_fallback")).toBe(
			'Office {"token": [REDACTED]}',
		);
		expect(
			sanitizeDeviceName('Office {"authorization":"Basic dXNlcjpwYXNz"}', "br_fallback"),
		).toBe('Office {"authorization":[REDACTED]}');
		expect(sanitizeDeviceName('Office {"cookie":"sid=abc; path=/"}', "br_fallback")).toBe(
			'Office {"cookie":[REDACTED]}',
		);
		expect(sanitizeDeviceName("Office token=[REDACTED]", "br_fallback")).toBe(
			"Office token=[REDACTED]",
		);
		expect(
			sanitizeDeviceName(
				'Office {"url":"https://example.com","password":"my secret"}',
				"br_fallback",
			),
		).toBe('Office {"url":" ","password":[REDACTED]}');
		expect(
			sanitizeDeviceName(
				'Office {url:https://example.com,password:"my secret"}',
				"br_fallback",
			),
		).toBe("Office {url: ,password:[REDACTED]}");
		expect(
			sanitizeDeviceName(
				'Office {"path":"/home/alice/work","password":"my secret"}',
				"br_fallback",
			),
		).toBe('Office {"path": ,"password":[REDACTED]}');
		expect(
			sanitizeDeviceName('Office {"accountToken":"demo-value"}', "br_fallback"),
		).toBe('Office {"accountToken":[REDACTED]}');
		expect(
			sanitizeDeviceName('Office {"client_secret":"demo-value"}', "br_fallback"),
		).toBe('Office {"client_secret":[REDACTED]}');
		expect(
			sanitizeDeviceName('Office {"pairingCode":"123456"}', "br_fallback"),
		).toBe('Office {"pairingCode":[REDACTED]}');
		expect(sanitizeDeviceName('Office cookie="sid=1"', "br_fallback")).toBe(
			"Office cookie=[REDACTED]",
		);
		expect(
			sanitizeDeviceName('Office authorization="Basic xyz"', "br_fallback"),
		).toBe("Office authorization=[REDACTED]");
		expect(
			sanitizeDeviceName("Office authorization: Basic dXNlcjpwYXNz", "br_fallback"),
		).toBe("Office authorization: [REDACTED]");
		expect(
			sanitizeDeviceName("Office authorization: [REDACTED]", "br_fallback"),
		).toBe("Office authorization: [REDACTED]");
		expect(
			sanitizeDeviceName("Office cookie: sid=1; theme=dark", "br_fallback"),
		).toBe("Office cookie: [REDACTED]");
		expect(
			sanitizeDeviceName("Office cookie: [REDACTED]", "br_fallback"),
		).toBe("Office cookie: [REDACTED]");
		const spacedWinPath = ["C:", "Users", "Alice Smith", "work"].join("\\");
		expect(sanitizeDeviceName(`Office ${spacedWinPath}`, "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName(`Office "${spacedWinPath}"`, "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName(`Office (${spacedWinPath})`, "br_fallback")).toBe("Office");
		const spacedJsonPathToken = sanitizeDeviceName(
			'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
			"br_fallback",
		);
		expect(spacedJsonPathToken).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		expect(spacedJsonPathToken).not.toContain("Alice");
		expect(spacedJsonPathToken).not.toContain("Smith");
		expect(spacedJsonPathToken).not.toContain("demo-value");
		expect(
			sanitizeDeviceName('Office cookie=sid=1, accountToken="demo-value"', "br_fallback"),
		).toBe("Office cookie=[REDACTED], accountToken=[REDACTED]");
		expect(
			sanitizeDeviceName('Office cookie=sid=1 accountToken="demo-value"', "br_fallback"),
		).toBe("Office cookie=[REDACTED]");
		expect(
			sanitizeDeviceName(`Office "/home/O'Connor Smith/work"`, "br_fallback"),
		).toBe("Office");
		expect(
			sanitizeDeviceName("Office /home/O'Connor Smith/work", "br_fallback"),
		).toBe("Office");
		const quotedWinDoubleQuotePath = `Office '${["C:", "Users", 'O"Connor', "work"].join("\\")}'`;
		expect(sanitizeDeviceName(quotedWinDoubleQuotePath, "br_fallback")).toBe("Office");
		const apostropheJsonPathToken = sanitizeDeviceName(
			`Office {"path":"/home/O'Connor Smith/work","accountToken":"demo-value"}`,
			"br_fallback",
		);
		expect(apostropheJsonPathToken).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		expect(apostropheJsonPathToken).not.toContain("O'Connor");
		expect(apostropheJsonPathToken).not.toContain("Smith");
		expect(apostropheJsonPathToken).not.toContain("demo-value");
		expect(
			sanitizeDeviceName('Office cookie: sid="abc"; theme=dark', "br_fallback"),
		).toBe("Office cookie: [REDACTED]");
		expect(
			sanitizeDeviceName('Office cookie: sid="abc, def"; theme=dark', "br_fallback"),
		).toBe("Office cookie: [REDACTED]");
		expect(
			sanitizeDeviceName('Office cookie: sid="unclosed secret', "br_fallback"),
		).toBe("Office cookie: [REDACTED]");
		expect(
			sanitizeDeviceName(
				'Office authorization: Digest username="alice", response="supersecret"',
				"br_fallback",
			),
		).toBe("Office authorization: [REDACTED]");
		expect(
			sanitizeDeviceName(
				'Office authorization: Digest username="alice", accountToken="demo-value"',
				"br_fallback",
			),
		).toBe("Office authorization: [REDACTED], accountToken=[REDACTED]");
		expect(
			sanitizeDeviceName('Office {"cookie":"sid=1","password":"my secret"}', "br_fallback"),
		).toBe('Office {"cookie":[REDACTED],"password":[REDACTED]}');
		// Round 6 Astra B1: punctuation-containing unquoted and nested-wrapped OS paths
		const commaWinPath = ["C:", "Users", "Smith, Alice", "work"].join("\\");
		const parenWinPath = ["C:", "Users", "Alice (Work)", "projects"].join("\\");
		expect(sanitizeDeviceName(`Office ${commaWinPath}`, "br_fallback")).toBe("Office");
		expect(sanitizeDeviceName(`Office ${parenWinPath}`, "br_fallback")).toBe("Office");
		expect(
			sanitizeDeviceName("Office /home/Alice Smith (Work)/projects", "br_fallback"),
		).toBe("Office");
		expect(sanitizeDeviceName(`Office (${parenWinPath})`, "br_fallback")).toBe("Office");
		const unquotedCommaJsonPathToken = sanitizeDeviceName(
			`Office {"path":${commaWinPath},"accountToken":"demo-value"}`,
			"br_fallback",
		);
		expect(unquotedCommaJsonPathToken).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		expect(unquotedCommaJsonPathToken).not.toContain("Smith");
		expect(unquotedCommaJsonPathToken).not.toContain("Alice");
		expect(unquotedCommaJsonPathToken).not.toContain("demo-value");
		expect(
			sanitizeAccountDeviceName(`Office ${commaWinPath}`, "safe-host"),
		).toBe("Office");
		expect(
			sanitizeAccountDeviceName("Office Bearer secret-tok-123", "safe-host"),
		).toBe("safe-host");
		// Round 7 Astra B1 & B2: compound authorization/cookie headers & brace/quote OS paths
		const braceWinPath = ["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\");
		const quoteUnixPath = ["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/");
		const escapedQuoteUnixPath = ["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/");
		expect(
			sanitizeDeviceName("Office authHeader: Basic demo-value", "br_fallback"),
		).toBe("Office authHeader: [REDACTED]");
		expect(
			sanitizeDeviceName("Office authorizationHeader: Basic demo-value", "br_fallback"),
		).toBe("Office authorizationHeader: [REDACTED]");
		expect(
			sanitizeDeviceName("Office sessionCookie: sid=first; session=demo-value", "br_fallback"),
		).toBe("Office sessionCookie: [REDACTED]");
		expect(sanitizeDeviceName(`Office ${braceWinPath}`, "br_fallback")).toBe("Office");
		expect(
			sanitizeDeviceName(`Office ${quoteUnixPath}`, "br_fallback"),
		).toBe("Office");
		const escapedQuoteJsonPath = sanitizeDeviceName(
			`Office {"path":"${escapedQuoteUnixPath}","accountToken":"demo-value"}`,
			"br_fallback",
		);
		expect(escapedQuoteJsonPath).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		expect(escapedQuoteJsonPath).not.toContain("HQ");
		expect(escapedQuoteJsonPath).not.toContain("Alice");
		expect(escapedQuoteJsonPath).not.toContain("demo-value");
		const braceJsonPath = sanitizeDeviceName(
			`Office {"path":${braceWinPath},"accountToken":"demo-value"}`,
			"br_fallback",
		);
		expect(braceJsonPath).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		expect(braceJsonPath).not.toContain("EU");
		expect(braceJsonPath).not.toContain("Alice");
		expect(braceJsonPath).not.toContain("demo-value");
		expect(
			sanitizeLocalUrls([
				"http://192.168.1.10:31337/v1/health?token=secret",
				"http://user:pass@192.168.1.10:31337",
				"file:///etc/passwd",
				"https://pc.lan:8443/path#hash",
				"http://192.168.1.10:31337/duplicate",
			]),
		).toEqual(["http://192.168.1.10:31337", "https://pc.lan:8443"]);

		let wall = Date.parse("2026-12-25T10:00:00.000Z");
		let mono = 0;
		const leaseManager = new AccountMasterLeaseManager({ nowMonoMs: () => mono });
		const registry = new AccountMasterRegistry({ now: () => wall });

		registry.registerBridge({
			accountId: "acc-1",
			bridgeId: "br_pc_one",
			deviceName: "Desk PC",
			platform: "win32",
			requestedRole: "auto",
			leaseManager,
		});
		wall += 1_000;
		registry.registerBridge({
			accountId: "acc-1",
			bridgeId: "br_pc_two",
			deviceName: "MacBook",
			platform: "darwin",
			requestedRole: "auto",
			leaseManager,
		});
		wall += 1_000;
		registry.registerBridge({
			accountId: "acc-1",
			bridgeId: "br_pc_three",
			deviceName: "Linux Box",
			platform: "linux",
			requestedRole: "auto",
			leaseManager,
		});
		wall += 1_000;
		registry.markOffline("acc-1", "br_pc_two");

		const snap = registry.getAccountMasterSnapshot(
			"acc-1",
			leaseManager,
			"wss://relay.naia.land",
		);
		expect(snap.masterBridgeId).toBe("br_pc_one");
		expect(snap.masterEpoch).toBe(1);
		expect(snap.bridges.map((b) => [b.bridgeId, b.role, b.online])).toEqual([
			["br_pc_one", "master", true],
			["br_pc_three", "standby", true],
			["br_pc_two", "standby", false],
		]);
	});

	it("releases previous-account active lease when a bridge switches accountId", () => {
		const mono = 1_000;
		const leaseManager = new AccountMasterLeaseManager({ nowMonoMs: () => mono });
		const registry = new AccountMasterRegistry();

		const first = registry.registerBridge({
			accountId: "acc-old",
			bridgeId: "br_switch_1",
			requestedRole: "auto",
			leaseManager,
		});
		expect(first.ok).toBe(true);
		expect(leaseManager.getLease("acc-old")).toMatchObject({
			activeBridgeId: "br_switch_1",
			masterEpoch: 1,
		});

		const moved = registry.registerBridge({
			accountId: "acc-new",
			bridgeId: "br_switch_1",
			requestedRole: "auto",
			leaseManager,
		});
		expect(moved.ok).toBe(true);
		expect(leaseManager.getLease("acc-old")).toBeNull();
		expect(registry.hasBridge("acc-old", "br_switch_1")).toBe(false);
		expect(leaseManager.getLease("acc-new")).toMatchObject({
			activeBridgeId: "br_switch_1",
			masterEpoch: 1,
		});
		expect(registry.hasBridge("acc-new", "br_switch_1")).toBe(true);
	});
});

describe("RelayServer /v1/account/* discovery, auto-master/standby, promotion fencing, & persistence", () => {
	it("auto-assigns first PC as master (epoch 1) and second PC as standby without disrupting master", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acct-reg-auto-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));

		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: "wss://relay.naia.land",
			verifyAccountRequest: (req) => {
				const auth = req.headers.authorization;
				if (auth === "Bearer acct-a-token") return { accountId: "acct-a" };
				return null;
			},
		});
		cleanup.push(() => relay.close());

		const store1 = await PairingStore.create({ stateDir: join(dir, "pc1") });
		const code1 = store1.generateCode().code;
		const pc1 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store1,
			executionManager: new ExecutionManager(),
			pairingCode: code1,
			accountToken: "acct-a-token",
			role: "auto",
			deviceName: "Home Desktop",
			platform: "windows",
			heartbeatIntervalMs: 0,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc1" } }),
		});
		cleanup.push(() => pc1.close());
		await pc1.ready;
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 1,
		});

		const store2 = await PairingStore.create({ stateDir: join(dir, "pc2") });
		const code2 = store2.generateCode().code;
		const pc2 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store2,
			executionManager: new ExecutionManager(),
			pairingCode: code2,
			accountToken: "acct-a-token",
			role: "master",
			autoStandbyOnConflict: true,
			deviceName: "Office MacBook",
			platform: "macos",
			heartbeatIntervalMs: 0,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc2" } }),
		});
		cleanup.push(() => pc2.close());
		await pc2.ready;
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			role: "standby",
			masterEpoch: 1,
		});

		// Master PC #1 remains undisturbed and serves RPC; Standby PC #2 stays read-only
		expect(await callRelayRpc(relay, pc1, code1)).toMatchObject({
			type: "rpc_response",
			status: 200,
			body: { servedBy: "pc1" },
		});
		expect(await callRelayRpc(relay, pc2, code2)).toMatchObject({
			type: "rpc_response",
			status: 409,
			body: { error: "standby_bridge_read_only" },
		});

		// Also verify raw WS omitted-role auto registration becomes standby cleanly
		const pc3 = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken: "acct-a-token",
			deviceName: "Linux Workstation",
			platform: "linux",
		});
		expect(pc3.registeredFrame).toMatchObject({
			type: "bridge_registered",
			role: "standby",
			masterEpoch: 1,
		});

		const httpBase = `http://127.0.0.1:${relay.port}`;
		const res = await fetch(`${httpBase}/v1/account/master-bridge`, {
			headers: { Authorization: "Bearer acct-a-token" },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			accountId: string;
			masterBridgeId: string;
			masterEpoch: number;
			leaseUntil: number | null;
			relayUrl: string;
			bridges: Array<{ bridgeId: string; role: string; online: boolean; deviceName: string }>;
		};
		expect(body.accountId).toBe("acct-a");
		expect(body.masterBridgeId).toBe(pc1.bridgeId);
		expect(body.masterEpoch).toBe(1);
		expect(typeof body.leaseUntil).toBe("number");
		expect(body.relayUrl).toBe("wss://relay.naia.land");
		expect(body.bridges).toHaveLength(3);
		expect(body.bridges[0]).toMatchObject({
			bridgeId: pc1.bridgeId,
			role: "master",
			online: true,
			deviceName: "Home Desktop",
		});
	});

	it("enforces fail-closed 401 auth, CORS origin checks, fallback relayUrl, and strict cross-account isolation", async () => {
		// 1. Fail-closed when verifyAccountRequest is not configured at all
		const unauthRelay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanup.push(() => unauthRelay.close());
		const noAuthRes = await fetch(
			`http://127.0.0.1:${unauthRelay.port}/v1/account/master-bridge`,
		);
		expect(noAuthRes.status).toBe(401);

		// 2. Authenticated relay with two accounts (Account A & Account B)
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			verifyAccountRequest: (req) => {
				const token = req.headers.authorization;
				if (token === "Bearer token-a") return { accountId: "account-a" };
				if (token === "Bearer token-b") return { accountId: "account-b" };
				if (token === "Bearer boom") throw new Error("secret verifier stack detail");
				return null;
			},
		});
		cleanup.push(() => relay.close());

		const pcA = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken: "token-a",
			role: "auto",
			deviceName: "Alice PC",
			platform: "macos",
		});
		const pcB = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken: "token-b",
			role: "auto",
			deviceName: "Bob PC",
			platform: "windows",
		});

		const base = `http://127.0.0.1:${relay.port}`;

		// Unauthenticated & throwing verifier both fail closed with 401 and no stack trace leak
		const unauth1 = await fetch(`${base}/v1/account/master-bridge`);
		expect(unauth1.status).toBe(401);
		const unauth2 = await fetch(`${base}/v1/account/bridges`, {
			headers: { Authorization: "Bearer invalid" },
		});
		expect(unauth2.status).toBe(401);
		const unauth3 = await fetch(`${base}/v1/account/master-bridge`, {
			headers: { Authorization: "Bearer boom" },
		});
		expect(unauth3.status).toBe(401);
		expect(await unauth3.text()).not.toContain("secret verifier stack detail");

		// Forbidden Origin rejected with 403; allowed Origin gets exact CORS header (no wildcard)
		const badOrigin = await fetch(`${base}/v1/account/master-bridge`, {
			headers: {
				Authorization: "Bearer token-a",
				Origin: "https://evil.example.com",
			},
		});
		expect(badOrigin.status).toBe(403);

		const okOrigin = await fetch(`${base}/v1/account/master-bridge`, {
			headers: {
				Authorization: "Bearer token-a",
				Origin: "https://www.naia.land",
			},
		});
		expect(okOrigin.status).toBe(200);
		expect(okOrigin.headers.get("access-control-allow-origin")).toBe("https://www.naia.land");
		expect(okOrigin.headers.get("access-control-allow-origin")).not.toBe("*");

		const snapA = (await okOrigin.json()) as {
			accountId: string;
			masterBridgeId: string;
			masterEpoch: number;
			leaseUntil: number | null;
			relayUrl: string;
			bridges: Array<{ bridgeId: string }>;
		};
		expect(snapA.accountId).toBe("account-a");
		expect(snapA.masterBridgeId).toBe(pcA.bridgeId);
		expect(snapA.masterEpoch).toBe(1);
		expect(snapA.relayUrl).toBe(`ws://127.0.0.1:${relay.port}`);
		expect(snapA.bridges.map((b) => b.bridgeId)).toEqual([pcA.bridgeId]);

		// Account B cannot see Account A's bridges
		const bridgesBRes = await fetch(`${base}/v1/account/bridges`, {
			headers: { Authorization: "Bearer token-b" },
		});
		expect(bridgesBRes.status).toBe(200);
		const bridgesB = (await bridgesBRes.json()) as {
			accountId: string;
			bridges: Array<{ bridgeId: string }>;
		};
		expect(bridgesB.accountId).toBe("account-b");
		expect(bridgesB.bridges.map((b) => b.bridgeId)).toEqual([pcB.bridgeId]);

		// Cross-account promotion attempt fails closed with 404 bridge_not_found
		const crossPromote = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer token-b",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: pcA.bridgeId }),
		});
		expect(crossPromote.status).toBe(404);
		expect(await crossPromote.json()).toMatchObject({ error: "bridge_not_found" });

		// Invalid bridgeId fails closed with 400
		const badBridgeId = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer token-a",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: "../etc/passwd" }),
		});
		expect(badBridgeId.status).toBe(400);
		expect(await badBridgeId.json()).toMatchObject({ error: "invalid_bridge_id" });

		// Wrong HTTP method -> 405, OPTIONS preflight -> 204, oversized body -> 413
		const wrongMethod = await fetch(`${base}/v1/account/master-bridge`, {
			method: "POST",
			headers: { Authorization: "Bearer token-a" },
		});
		expect(wrongMethod.status).toBe(405);

		const preflight = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "OPTIONS",
			headers: { Origin: "https://dev.naia.land" },
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("https://dev.naia.land");

		const oversized = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer token-a",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: pcA.bridgeId, pad: "x".repeat(20_000) }),
		});
		expect(oversized.status).toBe(413);
		expect(await oversized.json()).toMatchObject({ error: "payload_too_large" });

		// Account A remains completely unaffected (still epoch 1, pcA master)
		const verifyA = await fetch(`${base}/v1/account/master-bridge`, {
			headers: { Authorization: "Bearer token-a" },
		});
		expect(await verifyA.json()).toMatchObject({
			masterBridgeId: pcA.bridgeId,
			masterEpoch: 1,
		});
	});

	it("live WS promotion E2E: fences old master, promotes standby PC #2, broadcasts master_changed to mobile client, and rejects stale heartbeat/mutation", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acct-reg-promote-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));

		const leaseManager = new AccountMasterLeaseManager();
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			masterLeaseManager: leaseManager,
			publicRelayUrl: "wss://relay.naia.land",
			verifyAccountRequest: (req) =>
				req.headers.authorization === "Bearer user-jwt" ? { accountId: "acct-promo" } : null,
		});
		cleanup.push(() => relay.close());

		// PC #1 connects via raw WS so we can assert exact wire frames & stale heartbeat rejection
		const pc1 = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken: "user-jwt",
			role: "auto",
			deviceName: "Old Master PC",
			platform: "windows",
		});
		expect(pc1.registeredFrame).toMatchObject({
			role: "master",
			masterEpoch: 1,
		});

		// PC #2 connects via real RelayBridgeClient in auto mode -> becomes standby
		const store2 = await PairingStore.create({ stateDir: join(dir, "pc2") });
		const code2 = store2.generateCode().code;
		const pc2 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store2,
			executionManager: new ExecutionManager(),
			pairingCode: code2,
			accountToken: "user-jwt",
			role: "auto",
			deviceName: "New Master Laptop",
			platform: "macos",
			heartbeatIntervalMs: 0,
			rpcHandler: async () => ({ status: 200, body: { promoted: true } }),
		});
		cleanup.push(() => pc2.close());
		await pc2.ready;
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			role: "standby",
			masterEpoch: 1,
		});

		// Connected mobile client WS attached to PC #1 (belongs to acct-promo)
		const mobileWs = new WebSocket(`${relay.url}/relay/client?bridgeId=${pc1.bridgeId}`);
		cleanup.push(async () => {
			if (mobileWs.readyState === WebSocket.OPEN || mobileWs.readyState === WebSocket.CONNECTING) {
				mobileWs.close();
			}
		});
		const mobileFrames: Array<Record<string, unknown>> = [];
		mobileWs.addEventListener("message", (ev) => {
			mobileFrames.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
		});
		await new Promise<void>((resolve, reject) => {
			mobileWs.addEventListener("open", () => resolve(), { once: true });
			mobileWs.addEventListener("error", reject, { once: true });
		});

		// Promote PC #2 via HTTP API
		const base = `http://127.0.0.1:${relay.port}`;
		const promoRes = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer user-jwt",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: pc2.bridgeId }),
		});
		expect(promoRes.status).toBe(200);
		const promoBody = (await promoRes.json()) as {
			ok: boolean;
			masterBridgeId: string;
			masterEpoch: number;
			bridges: Array<{ bridgeId: string; role: string }>;
		};
		expect(promoBody).toMatchObject({
			ok: true,
			accountId: "acct-promo",
			masterBridgeId: pc2.bridgeId,
			masterEpoch: 2,
			relayUrl: "wss://relay.naia.land",
		});
		expect(promoBody.bridges[0]).toMatchObject({ bridgeId: pc2.bridgeId, role: "master" });
		expect(promoBody.bridges[1]).toMatchObject({ bridgeId: pc1.bridgeId, role: "standby" });

		// 1. Old Master PC #1 immediately received master_fenced (reason: promoted_other_master)
		await until(() =>
			pc1.frames.some(
				(f) =>
					f.type === "master_fenced" &&
					f.currentEpoch === 2 &&
					f.reason === "promoted_other_master",
			),
		);

		// 2. Mobile client WS immediately received master_changed for epoch 2
		await until(() =>
			mobileFrames.some(
				(f) =>
					f.type === "master_changed" &&
					f.accountId === "acct-promo" &&
					f.bridgeId === pc2.bridgeId &&
					f.masterEpoch === 2,
			),
		);

		// 3. Promoted PC #2 transitioned to active_master (epoch 2) and now executes RPCs
		await until(() => pc2.getMasterLeaseStatus()?.state === "active_master");
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 2,
		});
		expect(await callRelayRpc(relay, pc2, code2)).toMatchObject({
			type: "rpc_response",
			status: 200,
			body: { promoted: true },
		});

		// 4. Discovery endpoint reflects PC #2 as canonical master at epoch 2
		const discoveryRes = await fetch(`${base}/v1/account/master-bridge`, {
			headers: { Authorization: "Bearer user-jwt" },
		});
		expect(discoveryRes.status).toBe(200);
		expect(await discoveryRes.json()).toMatchObject({
			masterBridgeId: pc2.bridgeId,
			masterEpoch: 2,
		});

		// 5. Old Master PC #1's stale mutation and stale heartbeat (epoch 1) are rejected with stale_master_epoch
		expect(() => leaseManager.assertMutationEpoch("acct-promo", pc1.bridgeId, 1)).toThrow(
			StaleMasterEpochError,
		);
		pc1.ws.send(
			JSON.stringify({
				type: "master_heartbeat",
				accountId: "acct-promo",
				bridgeId: pc1.bridgeId,
				heartbeatSeq: 1,
				masterEpoch: 1,
			}),
		);
		await until(() =>
			pc1.frames.some(
				(f) =>
					f.type === "master_fenced" &&
					f.currentEpoch === 2 &&
					f.reason === "stale_master_epoch",
			),
		);

		// 6. Disconnecting PC #2 marks it offline while keeping it visible in /v1/account/bridges
		await pc2.close();
		await until(() => relay.activeBridgeCount() < 2);
		const afterDisconnectRes = await fetch(`${base}/v1/account/bridges`, {
			headers: { Authorization: "Bearer user-jwt" },
		});
		const afterDisconnect = (await afterDisconnectRes.json()) as {
			bridges: Array<{ bridgeId: string; online: boolean }>;
		};
		expect(afterDisconnect.bridges.find((b) => b.bridgeId === pc2.bridgeId)).toMatchObject({
			bridgeId: pc2.bridgeId,
			online: false,
		});
	});

	it("preserves monotonic masterEpoch across relay-server restart using FileMasterEpochStore", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acct-reg-persist-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));
		const epochFile = join(dir, "master-epochs.json");

		const verify = (req: { headers: { authorization?: string } }) =>
			req.headers.authorization === "Bearer persist-jwt"
				? { accountId: "acct-persist" }
				: null;

		const relay1 = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			masterEpochStore: new FileMasterEpochStore(epochFile),
			verifyAccountRequest: verify,
		});

		const pc1 = await openRawBridgeWs({
			relayUrl: relay1.url,
			accountToken: "persist-jwt",
			role: "auto",
			deviceName: "PC-1",
		});
		const pc2 = await openRawBridgeWs({
			relayUrl: relay1.url,
			accountToken: "persist-jwt",
			role: "auto",
			deviceName: "PC-2",
		});
		expect(pc1.registeredFrame.masterEpoch).toBe(1);
		expect(pc2.registeredFrame.role).toBe("standby");

		const promoRes = await fetch(
			`http://127.0.0.1:${relay1.port}/v1/account/master-bridge/promote`,
			{
				method: "POST",
				headers: {
					Authorization: "Bearer persist-jwt",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ bridgeId: pc2.bridgeId }),
			},
		);
		expect(promoRes.status).toBe(200);
		expect((await promoRes.json()) as { masterEpoch: number }).toMatchObject({ masterEpoch: 2 });

		await relay1.close();

		// Restart relay server with a brand-new FileMasterEpochStore reading the same file
		const relay2 = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			masterEpochStore: new FileMasterEpochStore(epochFile),
			verifyAccountRequest: verify,
		});
		cleanup.push(() => relay2.close());

		const preConnectRes = await fetch(
			`http://127.0.0.1:${relay2.port}/v1/account/master-bridge`,
			{
				headers: { Authorization: "Bearer persist-jwt" },
			},
		);
		expect(preConnectRes.status).toBe(200);
		expect(await preConnectRes.json()).toMatchObject({
			accountId: "acct-persist",
			masterBridgeId: null,
			masterEpoch: 2,
			leaseUntil: null,
			bridges: [],
		});

		// Reconnecting a bridge after restart monotonically advances epoch 2 -> 3
		const pcReconnected = await openRawBridgeWs({
			relayUrl: relay2.url,
			accountToken: "persist-jwt",
			role: "auto",
			deviceName: "PC-2",
		});
		expect(pcReconnected.registeredFrame).toMatchObject({
			role: "master",
			masterEpoch: 3,
		});

		const postConnectRes = await fetch(
			`http://127.0.0.1:${relay2.port}/v1/account/master-bridge`,
			{
				headers: { Authorization: "Bearer persist-jwt" },
			},
		);
		expect(await postConnectRes.json()).toMatchObject({
			masterBridgeId: pcReconnected.bridgeId,
			masterEpoch: 3,
		});
	});

	it("never leaks raw tokens, private keys, pairing secrets, or host filesystem paths in /v1/account/* responses", async () => {
		const accountToken = "super-secret-account-bearer-token-999";
		const pairingCode = "987654-secret-pair";
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: "wss://relay.naia.land",
			verifyAccountRequest: (req) =>
				req.headers.authorization === `Bearer ${accountToken}`
					? { accountId: "acct-sec" }
					: null,
		});
		cleanup.push(() => relay.close());

		const syntheticSk = ["sk", "live", "secretkey1234567890"].join("-");
		const pc = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken,
			role: "auto",
			pairingCode,
			deviceName: `PC ${syntheticSk} Bearer leakme-token-xyz`,
			platform: "linux",
			localUrls: [
				"http://admin:superpass@192.168.0.5:31337/?token=leaked-query",
				"file:///home/alice/.config/naia/identity.json",
				"http://192.168.0.5:31337/v1/secret?api_key=abc",
			],
		});
		const pcPathName = await openRawBridgeWs({
			relayUrl: relay.url,
			accountToken,
			role: "auto",
			deviceName: "/home/alice/.ssh/id_ed25519",
			platform: "linux",
		});

		const base = `http://127.0.0.1:${relay.port}`;
		const headers = { Authorization: `Bearer ${accountToken}` };

		const [masterText, bridgesText, promoteText] = await Promise.all([
			fetch(`${base}/v1/account/master-bridge`, { headers }).then((r) => r.text()),
			fetch(`${base}/v1/account/bridges`, { headers }).then((r) => r.text()),
			fetch(`${base}/v1/account/master-bridge/promote`, {
				method: "POST",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({ bridgeId: pcPathName.bridgeId }),
			}).then((r) => r.text()),
		]);

		const combined = `${masterText}\n${bridgesText}\n${promoteText}`;
		const forbiddenSubstrings = [
			accountToken,
			pairingCode,
			hashPairingCode(pairingCode),
			pc.identity.publicKey,
			pc.identity.privateKeyPem,
			"PRIVATE KEY",
			syntheticSk,
			"leakme-token-xyz",
			"admin:superpass",
			"leaked-query",
			"api_key=abc",
			"/home/alice",
			"file://",
		];
		for (const secret of forbiddenSubstrings) {
			expect(combined).not.toContain(secret);
		}

		// Valid sanitized local URL origin is preserved without path/query
		const parsedBridges = JSON.parse(bridgesText) as {
			bridges: Array<{ bridgeId: string; localUrls?: string[]; deviceName: string }>;
		};
		const firstBridge = parsedBridges.bridges.find((b) => b.bridgeId === pc.bridgeId);
		expect(firstBridge?.localUrls).toEqual(["http://192.168.0.5:31337"]);
		const secondBridge = parsedBridges.bridges.find((b) => b.bridgeId === pcPathName.bridgeId);
		expect(secondBridge?.deviceName).toBe(pcPathName.bridgeId);
	});

	it("promotes a standby PC cleanly after +30,000ms idle (>= 28s) without stale registration clock self-fencing", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acct-reg-delayed-promo-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));

		let nowMono = 1_000;
		let nowWall = 1_700_000_000_000;
		const advance = (ms: number) => {
			nowMono += ms;
			nowWall += ms;
		};

		const leaseManager = new AccountMasterLeaseManager({
			nowMonoMs: () => nowMono,
			leaseTtlMs: 30_000,
		});
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			nowMonoMs: () => nowMono,
			masterLeaseManager: leaseManager,
			verifyAccountRequest: (req) =>
				req.headers.authorization === "Bearer delay-jwt" ? { accountId: "acct-delay" } : null,
		});
		cleanup.push(() => relay.close());

		const store1 = await PairingStore.create({ stateDir: join(dir, "pc1") });
		const code1 = store1.generateCode().code;
		const pc1 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store1,
			executionManager: new ExecutionManager(),
			pairingCode: code1,
			accountToken: "delay-jwt",
			role: "auto",
			deviceName: "Primary PC",
			platform: "windows",
			heartbeatIntervalMs: 250,
			nowMonoMs: () => nowMono,
			nowWallMs: () => nowWall,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc1" } }),
		});
		cleanup.push(() => pc1.close());
		await pc1.ready;
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 1,
		});

		const store2 = await PairingStore.create({ stateDir: join(dir, "pc2") });
		const code2 = store2.generateCode().code;
		const pc2 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store2,
			executionManager: new ExecutionManager(),
			pairingCode: code2,
			accountToken: "delay-jwt",
			role: "auto",
			deviceName: "Standby PC",
			platform: "macos",
			heartbeatIntervalMs: 250,
			nowMonoMs: () => nowMono,
			nowWallMs: () => nowWall,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc2" } }),
		});
		cleanup.push(() => pc2.close());
		await pc2.ready;
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			role: "standby",
			masterEpoch: 1,
		});

		// Advance controlled clock by +30,000ms total while keeping pc1 alive via heartbeats
		for (let step = 0; step < 2; step++) {
			advance(15_000);
			await until(() => (pc1.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);
		}
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			masterEpoch: 1,
		});
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			masterEpoch: 1,
		});

		const base = `http://127.0.0.1:${relay.port}`;
		const promoRes = await fetch(`${base}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer delay-jwt",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: pc2.bridgeId }),
		});
		expect(promoRes.status).toBe(200);

		await until(() => pc2.getMasterLeaseStatus()?.state === "active_master");
		const pc2Status = pc2.getMasterLeaseStatus();
		expect(pc2Status).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 2,
		});
		expect(pc2Status?.leaseExpiresInMs).toBeGreaterThan(20_000);

		await until(() => pc1.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "lease_expired_fenced",
			masterEpoch: 2,
			fenceReason: "promoted_other_master",
		});

		// Verify subsequent heartbeat on pc2 succeeds and renews the lease
		advance(10_000);
		await until(() => (pc2.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 2,
		});
		expect(leaseManager.getLease("acct-delay")).toMatchObject({
			activeBridgeId: pc2.bridgeId,
			masterEpoch: 2,
		});
		expect(await callRelayRpc(relay, pc2, code2)).toMatchObject({
			type: "rpc_response",
			status: 200,
			body: { servedBy: "pc2" },
		});
	});

	it("supports re-promotion of a previously-master PC (pc1 -> pc2 -> pc1) and self re-promotion (pc1 -> pc1) with zero unhandled rejections", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acct-reg-repromote-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));

		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => {
			unhandled.push(err);
		};
		process.on("unhandledRejection", onUnhandled);
		cleanup.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		let nowMono = 1_000;
		let nowWall = 1_700_000_000_000;
		const advance = (ms: number) => {
			nowMono += ms;
			nowWall += ms;
		};

		const leaseManager = new AccountMasterLeaseManager({
			nowMonoMs: () => nowMono,
			leaseTtlMs: 30_000,
		});
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			nowMonoMs: () => nowMono,
			masterLeaseManager: leaseManager,
			verifyAccountRequest: (req) =>
				req.headers.authorization === "Bearer repromo-jwt"
					? { accountId: "acct-repromo" }
					: null,
		});
		cleanup.push(() => relay.close());

		const store1 = await PairingStore.create({ stateDir: join(dir, "pc1") });
		const code1 = store1.generateCode().code;
		const pc1 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store1,
			executionManager: new ExecutionManager(),
			pairingCode: code1,
			accountToken: "repromo-jwt",
			role: "auto",
			deviceName: "PC-1",
			platform: "linux",
			heartbeatIntervalMs: 250,
			nowMonoMs: () => nowMono,
			nowWallMs: () => nowWall,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc1" } }),
		});
		cleanup.push(() => pc1.close());
		await pc1.ready;

		const store2 = await PairingStore.create({ stateDir: join(dir, "pc2") });
		const code2 = store2.generateCode().code;
		const pc2 = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: store2,
			executionManager: new ExecutionManager(),
			pairingCode: code2,
			accountToken: "repromo-jwt",
			role: "auto",
			deviceName: "PC-2",
			platform: "macos",
			heartbeatIntervalMs: 250,
			nowMonoMs: () => nowMono,
			nowWallMs: () => nowWall,
			rpcHandler: async () => ({ status: 200, body: { servedBy: "pc2" } }),
		});
		cleanup.push(() => pc2.close());
		await pc2.ready;

		// Ensure pc1 has already sent at least one heartbeat (tracker.seq >= 1)
		advance(5_000);
		await until(() => (pc1.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);

		const base = `http://127.0.0.1:${relay.port}`;
		const promote = (bridgeId: string) =>
			fetch(`${base}/v1/account/master-bridge/promote`, {
				method: "POST",
				headers: {
					Authorization: "Bearer repromo-jwt",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ bridgeId }),
			});

		// Step 1: pc1 -> pc2 (epoch 2)
		const promo2 = await promote(pc2.bridgeId);
		expect(promo2.status).toBe(200);
		await until(() => pc2.getMasterLeaseStatus()?.state === "active_master");
		await until(() => pc1.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "lease_expired_fenced",
			masterEpoch: 2,
			fenceReason: "promoted_other_master",
		});

		advance(5_000);
		await until(() => (pc2.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);

		// Step 2: pc2 -> pc1 re-promotion (epoch 3)
		const promo3 = await promote(pc1.bridgeId);
		expect(promo3.status).toBe(200);
		await until(() => pc1.getMasterLeaseStatus()?.state === "active_master");
		const pc1StatusEpoch3 = pc1.getMasterLeaseStatus();
		expect(pc1StatusEpoch3).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 3,
		});
		expect(pc1StatusEpoch3?.leaseExpiresInMs).toBeGreaterThan(20_000);
		expect(pc1StatusEpoch3?.fenceReason).toBeUndefined();

		await until(() => pc2.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "lease_expired_fenced",
			masterEpoch: 3,
			fenceReason: "promoted_other_master",
		});

		// Subsequent heartbeat and RPC on re-promoted pc1 succeed
		advance(10_000);
		await until(() => (pc1.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			masterEpoch: 3,
		});
		expect(await callRelayRpc(relay, pc1, code1)).toMatchObject({
			type: "rpc_response",
			status: 200,
			body: { servedBy: "pc1" },
		});

		// Step 3: self re-promotion pc1 -> pc1 (epoch 4)
		// Synchronize right after a heartbeat ack so no stale epoch-3 heartbeat is in flight.
		advance(5_000);
		await until(() => (pc1.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);
		const promo4 = await promote(pc1.bridgeId);
		expect(promo4.status).toBe(200);
		await until(() => pc1.getMasterLeaseStatus()?.masterEpoch === 4);
		const pc1StatusEpoch4 = pc1.getMasterLeaseStatus();
		expect(pc1StatusEpoch4).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 4,
		});
		expect(pc1StatusEpoch4?.leaseExpiresInMs).toBeGreaterThan(20_000);

		advance(10_000);
		await until(() => (pc1.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28_000);
		expect(pc1.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			masterEpoch: 4,
		});
		expect(unhandled).toEqual([]);
	});
});
