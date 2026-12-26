// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	AccountMasterDiscoveryClient,
	AccountMasterDiscoveryError,
	type AccountMasterSnapshot,
	DEFAULT_DEV_PUBLIC_RELAY_URL,
	DEFAULT_PROD_PUBLIC_RELAY_URL,
	resolveDefaultPublicRelayUrl,
	resolveZeroConfigBridgeTarget,
	validateLanFastPathUrl,
} from "../account-master-discovery";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function makeSnapshot(
	overrides?: Partial<AccountMasterSnapshot>,
): AccountMasterSnapshot {
	return {
		accountId: "acct_jun_01",
		masterBridgeId: "br_pc_home",
		masterEpoch: 3,
		leaseUntil: 1_796_500_000_000,
		relayUrl: "wss://api.naia.land",
		bridges: [
			{
				bridgeId: "br_pc_home",
				deviceName: "Home Workstation",
				platform: "linux",
				role: "master",
				online: true,
				lastSeenAt: "2026-12-25T11:00:00.000Z",
			},
			{
				bridgeId: "br_pc_office",
				deviceName: "Office Laptop",
				platform: "win32",
				role: "standby",
				online: true,
				lastSeenAt: "2026-12-25T10:55:00.000Z",
			},
		],
		...overrides,
	};
}

describe("account-master-discovery (Wave 3 Slice R2)", () => {
	describe("resolveDefaultPublicRelayUrl", () => {
		it("returns validated built-in prod and dev WSS relay URLs", () => {
			expect(resolveDefaultPublicRelayUrl()).toBe(DEFAULT_PROD_PUBLIC_RELAY_URL);
			expect(resolveDefaultPublicRelayUrl("prod")).toBe("wss://api.naia.land");
			expect(resolveDefaultPublicRelayUrl("dev")).toBe(
				DEFAULT_DEV_PUBLIC_RELAY_URL,
			);
			expect(resolveDefaultPublicRelayUrl("dev")).toBe(
				"wss://api-dev.naia.land",
			);
		});
	});

	describe("AccountMasterDiscoveryClient.fetchAccountMaster", () => {
		it("fetches and validates GET /v1/account/master-bridge with Bearer auth", async () => {
			const fetchMock = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					expect(String(input)).toBe(
						"https://api.naia.land/v1/account/master-bridge",
					);
					expect(init?.method).toBe("GET");
					const headers = init?.headers as Record<string, string>;
					expect(headers.Authorization).toBe("Bearer secret-acct-tok-999");
					return jsonResponse({
						accountId: "acct_jun_01",
						masterBridgeId: "br_pc_home",
						masterEpoch: 5,
						leaseUntil: 1_796_600_000_000,
						relayUrl: "wss://api.naia.land",
						bridges: [
							{
								bridgeId: "br_pc_home",
								deviceName: "Home PC",
								platform: "linux",
								role: "master",
								online: true,
								lastSeenAt: "2026-12-25T11:10:00.000Z",
							},
							{
								bridgeId: "br_pc_office",
								deviceName: "Bearer leaked-secret-value",
								platform: "darwin",
								role: "standby",
								online: false,
							},
						],
					});
				},
			);

			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const snap = await client.fetchAccountMaster({
				accountToken: "secret-acct-tok-999",
				baseUrl: "https://api.naia.land/",
			});

			expect(snap.accountId).toBe("acct_jun_01");
			expect(snap.masterBridgeId).toBe("br_pc_home");
			expect(snap.masterEpoch).toBe(5);
			expect(snap.relayUrl).toBe("wss://api.naia.land");
			expect(snap.bridges).toHaveLength(2);
			expect(snap.bridges[0]?.role).toBe("master");
			// Secret-like deviceName must be scrubbed to bridgeId fallback
			expect(snap.bridges[1]?.deviceName).toBe("br_pc_office");
			expect(snap.bridges[1]?.deviceName).not.toContain("leaked-secret-value");
		});

		it("maps HTTP 401 to unauthorized error without ever leaking accountToken", async () => {
			const token = "naia_live_super_secret_token_xyz";
			const fetchMock = vi.fn(async () =>
				jsonResponse(
					{
						error: "unauthorized",
						message: `Invalid token ${token} in Bearer ${token}`,
					},
					401,
				),
			);

			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			let caught: unknown;
			try {
				await client.fetchAccountMaster({
					accountToken: token,
					baseUrl: "https://api-dev.naia.land",
				});
			} catch (err) {
				caught = err;
			}

			expect(caught).toBeInstanceOf(AccountMasterDiscoveryError);
			const err = caught as AccountMasterDiscoveryError;
			expect(err.code).toBe("unauthorized");
			expect(err.status).toBe(401);
			expect(err.message).not.toContain(token);
		});

		it("rejects non-wss remote relayUrl fail-closed", async () => {
			for (const badRelay of [
				"ws://api.naia.land/relay",
				"http://api.naia.land/relay",
				"https://api.naia.land/relay",
				"wss://user:pass@api.naia.land/relay",
				"",
			]) {
				const fetchMock = vi.fn(async () =>
					jsonResponse(makeSnapshot({ relayUrl: badRelay })),
				);
				const client = new AccountMasterDiscoveryClient({
					fetchImpl: fetchMock as unknown as typeof fetch,
				});

				await expect(
					client.fetchAccountMaster({
						accountToken: "tok-valid",
						baseUrl: "https://api.naia.land",
					}),
				).rejects.toMatchObject({
					name: "AccountMasterDiscoveryError",
					code: "invalid_relay_url",
				});
			}
		});

		it("rejects malformed snapshot payloads fail-closed", async () => {
			const fetchMock = vi.fn(async () =>
				jsonResponse({
					accountId: "acct_1",
					masterBridgeId: "br_1",
					masterEpoch: -1,
					relayUrl: "wss://api.naia.land",
					bridges: [],
				}),
			);
			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			await expect(
				client.fetchAccountMaster({
					accountToken: "tok-valid",
					baseUrl: "https://api.naia.land",
				}),
			).rejects.toMatchObject({
				code: "invalid_response",
			});
		});
	});

	describe("AccountMasterDiscoveryClient.promotePcAsMaster & listAccountBridges", () => {
		it("promotes target PC bridge and returns incremented masterEpoch", async () => {
			const fetchMock = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					expect(String(input)).toBe(
						"https://api-dev.naia.land/v1/account/master-bridge/promote",
					);
					expect(init?.method).toBe("POST");
					expect(JSON.parse(String(init?.body))).toEqual({
						bridgeId: "br_pc_office",
					});
					return jsonResponse({
						ok: true,
						accountId: "acct_jun_01",
						masterBridgeId: "br_pc_office",
						masterEpoch: 4,
						leaseUntil: 1_796_650_000_000,
						relayUrl: "wss://api-dev.naia.land",
						bridges: [
							{
								bridgeId: "br_pc_home",
								deviceName: "Home Workstation",
								platform: "linux",
								role: "standby",
								online: true,
							},
							{
								bridgeId: "br_pc_office",
								deviceName: "Office Laptop",
								platform: "win32",
								role: "master",
								online: true,
							},
						],
					});
				},
			);

			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
				instance: "dev",
			});

			const promoted = await client.promotePcAsMaster({
				accountToken: "tok-promote-1",
				bridgeId: "br_pc_office",
			});

			expect(promoted.ok).toBe(true);
			expect(promoted.masterBridgeId).toBe("br_pc_office");
			expect(promoted.masterEpoch).toBe(4);
			expect(promoted.relayUrl).toBe("wss://api-dev.naia.land");
			expect(
				promoted.bridges.find((b) => b.bridgeId === "br_pc_office")?.role,
			).toBe("master");
			expect(
				promoted.bridges.find((b) => b.bridgeId === "br_pc_home")?.role,
			).toBe("standby");
		});

		it("handles 403/404 promotion errors cleanly without leaking token", async () => {
			const secretToken = "acct_secret_promote_987654";
			const fetchMock = vi.fn(async () =>
				jsonResponse(
					{
						error: "forbidden",
						message: `bridge not owned by token ${secretToken}`,
					},
					403,
				),
			);
			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			let caught: unknown;
			try {
				await client.promotePcAsMaster({
					accountToken: secretToken,
					baseUrl: "https://api.naia.land",
					bridgeId: "br_other_acct",
				});
			} catch (err) {
				caught = err;
			}

			expect(caught).toBeInstanceOf(AccountMasterDiscoveryError);
			const err = caught as AccountMasterDiscoveryError;
			expect(err.code).toBe("forbidden");
			expect(err.status).toBe(403);
			expect(err.message).not.toContain(secretToken);
		});

		it("lists account bridges via GET /v1/account/bridges", async () => {
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				expect(String(input)).toBe("https://api.naia.land/v1/account/bridges");
				return jsonResponse({
					bridges: makeSnapshot().bridges,
				});
			});
			const client = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const list = await client.listAccountBridges({
				accountToken: "tok-list",
			});
			expect(list).toHaveLength(2);
			expect(list[0]?.bridgeId).toBe("br_pc_home");
		});
	});

	describe("resolveZeroConfigBridgeTarget", () => {
		it("ALWAYS returns mobile_auto_relay on mobile native, ignoring loopback/LAN overrides", () => {
			const snapshot = makeSnapshot();
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_home", // even if matching masterBridgeId
				isMobileNative: true,
				allowLanFastPath: true,
				preferredLanUrl: "http://127.0.0.1:3940",
			});

			expect(target).toEqual({
				mode: "relay",
				relayUrl: "wss://api.naia.land",
				bridgeId: "br_pc_home",
				masterEpoch: 3,
				reason: "mobile_auto_relay",
			});
		});

		it("blocks loopback relayUrl fail-closed on mobile native", () => {
			const snapshot = makeSnapshot({ relayUrl: "ws://127.0.0.1:9000" });
			expect(() =>
				resolveZeroConfigBridgeTarget({
					snapshot,
					isMobileNative: true,
				}),
			).toThrowError(AccountMasterDiscoveryError);
		});

		it("returns http_local when this PC IS the Master", () => {
			const snapshot = makeSnapshot({ masterBridgeId: "br_pc_home" });
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_home",
				isMobileNative: false,
			});

			expect(target).toEqual({
				mode: "http_local",
				bridgeId: "br_pc_home",
				masterEpoch: 3,
				reason: "pc_local_master",
			});
		});

		it("returns account_auto_relay by default when PC is standby (zero-config)", () => {
			const snapshot = makeSnapshot({ masterBridgeId: "br_pc_home" });
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_office",
				isMobileNative: false,
			});

			expect(target).toEqual({
				mode: "relay",
				relayUrl: "wss://api.naia.land",
				bridgeId: "br_pc_home",
				masterEpoch: 3,
				reason: "account_auto_relay",
			});
		});

		it("returns http_lan_fastpath with fallbackRelayUrl when PC opts into valid LAN/Tailscale URL", () => {
			const snapshot = makeSnapshot({ masterBridgeId: "br_pc_home" });
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_office",
				isMobileNative: false,
				allowLanFastPath: true,
				preferredLanUrl: "https://home-pc.tail1234.ts.net/",
			});

			expect(target).toEqual({
				mode: "http_lan_fastpath",
				directUrl: "https://home-pc.tail1234.ts.net",
				fallbackRelayUrl: "wss://api.naia.land",
				bridgeId: "br_pc_home",
				masterEpoch: 3,
				reason: "pc_lan_fastpath",
			});
		});

		it("falls back to account_auto_relay when LAN fast-path URL is loopback or invalid", () => {
			const snapshot = makeSnapshot({ masterBridgeId: "br_pc_home" });
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_office",
				isMobileNative: false,
				allowLanFastPath: true,
				preferredLanUrl: "http://127.0.0.1:3940",
			});

			expect(target).toEqual({
				mode: "relay",
				relayUrl: "wss://api.naia.land",
				bridgeId: "br_pc_home",
				masterEpoch: 3,
				reason: "account_auto_relay",
			});
		});

		it("returns no_master when masterBridgeId is null", () => {
			const snapshot = makeSnapshot({ masterBridgeId: null, bridges: [] });
			const target = resolveZeroConfigBridgeTarget({
				snapshot,
				localBridgeId: "br_pc_office",
				isMobileNative: false,
			});

			expect(target).toEqual({
				mode: "no_master",
				reason: "no_master_registered",
			});
		});

		it("validates LAN/Tailscale fast-path URLs strictly", () => {
			expect(validateLanFastPathUrl("http://192.168.1.50:3940").ok).toBe(true);
			expect(validateLanFastPathUrl("https://pc.tailnet.ts.net").ok).toBe(true);
			expect(validateLanFastPathUrl("http://127.0.0.1:3940").ok).toBe(false);
			expect(validateLanFastPathUrl("http://localhost:3940").ok).toBe(false);
			expect(validateLanFastPathUrl("https://user:pass@192.168.1.50").ok).toBe(
				false,
			);
			expect(validateLanFastPathUrl("javascript:alert(1)").ok).toBe(false);
		});
	});
});
