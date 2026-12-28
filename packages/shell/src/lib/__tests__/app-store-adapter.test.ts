// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateAppToolParameters } from "../app-registry";
import {
	AppStoreHttpError,
	DEFAULT_WEB_APPS_SANDBOX_ORIGIN,
	DesktopTauriAppStoreAdapter,
	WebHttpAppStoreAdapter,
	getPlatformAppStoreAdapter,
	getWebAppsSandboxOrigin,
	isValidStoreAppId,
	parseHostedAppTools,
	readHostedPackageExtras,
	setPlatformAppStoreAdapterForTests,
} from "../app-store-adapter";
import { hasStoreEntitlement } from "../app-store-client";
import { loadConfig, saveConfig } from "../config";
import { onNaiaKeyUnauthorized } from "../lab-balance";
import { setWebAssetsModeForTests } from "../web-runtime/web-assets";
import {
	PORTAL_WEB_KEY_ENDPOINT,
	resetPortalSyncGuardForTests,
	WEB_REMOTE_KEY_STORAGE_KEY,
} from "../web-runtime/web-auth";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(),
}));

function jsonResponse(status: number, body: unknown): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	} as unknown as Response;
}

const CHARCARD_ID = "land.naia.charcard";
const charcardGrant = {
	app_id: CHARCARD_ID,
	status: "GRANTED",
	version: "0.1.0",
	artifact: {
		sha256: "a".repeat(64),
		signature: `ed25519:${"A".repeat(86)}==`,
		size: 1_045_438,
		manifest: { id: CHARCARD_ID, version: "0.1.0" },
	},
	download_path: `/v1/apps/entitlements/${CHARCARD_ID}/artifact`,
	verified_at: "2026-11-27T22:30:00.000Z",
};

describe("PlatformAppStoreAdapter & WebHttpAppStoreAdapter", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setWebAssetsModeForTests(true);
		setPlatformAppStoreAdapterForTests(null);
		vi.clearAllMocks();
	});

	afterEach(() => {
		setPlatformAppStoreAdapterForTests(null);
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("validates Store app IDs and resolves isolated sandbox origin", () => {
		expect(isValidStoreAppId("land.naia.slides")).toBe(true);
		expect(isValidStoreAppId("land.naia.cafelua-tarot")).toBe(true);
		expect(isValidStoreAppId("../etc/passwd")).toBe(false);
		expect(isValidStoreAppId("singleword")).toBe(false);
		expect(isValidStoreAppId("")).toBe(false);

		expect(getWebAppsSandboxOrigin()).toBe(DEFAULT_WEB_APPS_SANDBOX_ORIGIN);
		expect(getWebAppsSandboxOrigin("https://sandbox.naia.land/")).toBe(
			"https://sandbox.naia.land",
		);
	});

	it("fetches catalog (GET /v1/apps/products), entitlements (GET /v1/apps/entitlements), and purchases (POST /v1/apps/purchases) without Tauri invoke", async () => {
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-official-web-session-token",
		);
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
		});

		const calls: Array<{
			url: string;
			method: string;
			auth?: string;
			body?: string;
		}> = [];
		let slidesPurchased = false;

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				const headers = (init?.headers ?? {}) as Record<string, string>;
				const auth = headers["X-AnyLLM-Key"];
				const body = typeof init?.body === "string" ? init.body : undefined;
				calls.push({ url, method, auth, body });

				if (url === "https://api.naia.land/v1/apps/products") {
					return jsonResponse(200, {
						data: [
							{
								app_id: "land.naia.slides",
								version: "1.4.2",
								price_credits: 0,
								manifest: {
									name: "Naia Slides",
									names: { ko: "나이아 슬라이드", en: "Naia Slides" },
									icon: "📊",
									tools: [
										{
											name: "skill_slides_jump",
											description: "Jump to slide",
											parameters: { type: "object", properties: {} },
										},
									],
								},
							},
						],
					});
				}

				if (
					url === "https://api.naia.land/v1/apps/entitlements/land.naia.slides"
				) {
					return slidesPurchased
						? jsonResponse(200, { entitled: true })
						: jsonResponse(404, { detail: "Not entitled" });
				}

				if (
					url === "https://api.naia.land/v1/apps/purchases" &&
					method === "POST"
				) {
					slidesPurchased = true;
					return jsonResponse(201, { ok: true, app_id: "land.naia.slides" });
				}

				if (url === "https://api.naia.land/v1/apps/entitlements") {
					return jsonResponse(200, {
						data: [
							{
								app_id: "land.naia.slides",
								entitled: slidesPurchased,
								granted_at_ms: 1_763_000_000_000,
							},
						],
					});
				}

				return jsonResponse(500, { error: "unexpected route" });
			},
		);

		const adapter = new WebHttpAppStoreAdapter({
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land/",
			getShellOrigin: () => "https://app.naia.land",
		});

		const catalog = await adapter.listCatalog();
		expect(catalog).toHaveLength(1);
		expect(catalog[0]).toMatchObject({
			appId: "land.naia.slides",
			version: "1.4.2",
			priceCredits: 0,
		});

		expect(await adapter.checkEntitlement("land.naia.slides")).toBe(false);

		// Install triggers POST /v1/apps/purchases and records installedWebApps in config
		await adapter.installApp("land.naia.slides");
		expect(slidesPurchased).toBe(true);
		expect(loadConfig()?.installedWebApps).toEqual(["land.naia.slides"]);

		const purchaseCall = calls.find((c) => c.method === "POST");
		expect(purchaseCall).toEqual({
			url: "https://api.naia.land/v1/apps/purchases",
			method: "POST",
			auth: "Bearer gw-official-web-session-token",
			body: JSON.stringify({ app_id: "land.naia.slides" }),
		});

		// Installed manifests resolve to isolated sandbox origin with store_signature_verified
		const manifests = await adapter.listInstalledManifests();
		expect(manifests).toHaveLength(1);
		expect(manifests[0]).toMatchObject({
			id: "land.naia.slides",
			version: "1.4.2",
			htmlEntry:
				"https://apps-sandbox.naia.land/land.naia.slides/1.4.2/index.html",
			store_signature_verified: true,
		});

		// Batch listEntitlements also works when installedWebApps is unset
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
		});
		const fromServerEntitlements = await adapter.listInstalledManifests();
		expect(fromServerEntitlements.map((m) => m.id)).toEqual([
			"land.naia.slides",
		]);

		// Uninstall removes from pinned installedWebApps
		await adapter.installApp("land.naia.slides");
		await adapter.uninstallApp("land.naia.slides");
		expect(loadConfig()?.installedWebApps).toEqual([]);

		// Zero Tauri IPC calls throughout web mode
		expect(invoke).not.toHaveBeenCalled();
	});

	it("broadcasts unauthorized event on HTTP 401, surfaces insufficient_credits on 402, and treats 409 as idempotent owned", async () => {
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-expired-web-token-123",
		);
		let unauthorizedFired = 0;
		const off = onNaiaKeyUnauthorized(() => {
			unauthorizedFired += 1;
		});

		try {
			const adapter401 = new WebHttpAppStoreAdapter({
				fetchImpl: vi.fn(async () =>
					jsonResponse(401, { detail: "Token expired" }),
				) as unknown as typeof fetch,
				getGatewayUrl: () => "https://api.naia.land",
			});
			await expect(
				adapter401.checkEntitlement("land.naia.slides"),
			).rejects.toMatchObject({
				code: "unauthorized",
				status: 401,
			});
			expect(unauthorizedFired).toBe(1);

			const adapter402 = new WebHttpAppStoreAdapter({
				fetchImpl: vi.fn(async () =>
					jsonResponse(402, { detail: "Insufficient credits" }),
				) as unknown as typeof fetch,
				getGatewayUrl: () => "https://api.naia.land",
			});
			await expect(
				adapter402.purchaseApp("land.naia.cafelua-tarot"),
			).rejects.toMatchObject({
				code: "insufficient_credits",
				status: 402,
			});

			const adapter409 = new WebHttpAppStoreAdapter({
				fetchImpl: vi.fn(async () =>
					jsonResponse(409, { detail: "Already owned" }),
				) as unknown as typeof fetch,
				getGatewayUrl: () => "https://api.naia.land",
			});
			await expect(
				adapter409.purchaseApp("land.naia.slides"),
			).resolves.toBeUndefined();
		} finally {
			off();
		}
	});

	it("enforces cross-origin HTTPS sandbox isolation in resolveFrameSrc and blocks shell-origin mounting", () => {
		const adapter = new WebHttpAppStoreAdapter({
			getSandboxOrigin: () => "https://apps-sandbox.naia.land",
			getShellOrigin: () => "https://app.naia.land",
		});

		expect(
			adapter.resolveFrameSrc(
				"https://apps-sandbox.naia.land/land.naia.slides/1.0.0/index.html",
			),
		).toBe("https://apps-sandbox.naia.land/land.naia.slides/1.0.0/index.html");

		// Rejects shell same-origin (prevents localStorage token exfiltration)
		expect(() =>
			adapter.resolveFrameSrc("https://app.naia.land/apps/slides/index.html"),
		).toThrow(AppStoreHttpError);

		// Rejects plaintext HTTP even on sandbox host
		expect(() =>
			adapter.resolveFrameSrc(
				"http://apps-sandbox.naia.land/land.naia.slides/1.0.0/index.html",
			),
		).toThrow(AppStoreHttpError);
	});

	it("routes hasStoreEntitlement to WebHttpAppStoreAdapter in web mode and DesktopTauriAppStoreAdapter in desktop mode", async () => {
		const customWebAdapter = new WebHttpAppStoreAdapter({
			fetchImpl: vi.fn(async () =>
				jsonResponse(200, { entitled: true }),
			) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			getAuthKey: () => "gw-web-entitlement-key",
		});
		setPlatformAppStoreAdapterForTests(customWebAdapter);

		expect(await hasStoreEntitlement("land.naia.slides")).toBe(true);
		expect(invoke).not.toHaveBeenCalled();

		// Switch to desktop mode -> uses DesktopTauriAppStoreAdapter
		setPlatformAppStoreAdapterForTests(null);
		setWebAssetsModeForTests(false);
		vi.mocked(invoke).mockResolvedValueOnce(true);
		expect(getPlatformAppStoreAdapter()).toBeInstanceOf(
			DesktopTauriAppStoreAdapter,
		);
		expect(await hasStoreEntitlement("land.naia.slides")).toBe(true);
		expect(invoke).toHaveBeenCalledWith(
			"app_store_has_entitlement",
			expect.objectContaining({ appId: "land.naia.slides" }),
		);
	});

	it("opens the official store in a new tab with the web target", async () => {
		const adapter = new WebHttpAppStoreAdapter();
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

		await adapter.openStoreSurface("https://naia.land/ko/apps");
		expect(openSpy).toHaveBeenCalledExactlyOnceWith(
			"https://naia.land/ko/apps?target=web",
			"_blank",
			"noopener,noreferrer",
		);
	});

	it.each(["land.naia.paid", "land.naia.slides"])(
		"fails closed and never purchases %s from a link with an unexpected entitlement response",
		async (appId) => {
			const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
				jsonResponse(200, { status: "unexpected" }),
			);
			const adapter = new WebHttpAppStoreAdapter({
				stage1HostedCatalog: true,
				fetchImpl,
				getGatewayUrl: () => "https://gateway.example",
				getAuthKey: () => "gw-test-entitlement-key",
			});
			await expect(adapter.checkEntitlement(appId)).resolves.toBe(false);
			fetchImpl.mockClear();
			await expect(adapter.installApp(appId, { purchaseIfNeeded: false })).rejects.toMatchObject({
				code: "not_entitled",
			});
			expect(fetchImpl).toHaveBeenCalledOnce();
			expect(String(fetchImpl.mock.calls[0][0])).toContain("/v1/apps/entitlements/");
			expect(loadConfig()).toBeNull();
		},
	);

	it.each([charcardGrant, { data: charcardGrant }])(
		"installs Character Cards with the gateway GRANTED contract without purchasing (%#)",
		async (grant) => {
			const fetchImpl = vi.fn(async () => jsonResponse(200, grant));
			const adapter = new WebHttpAppStoreAdapter({
				fetchImpl,
				getGatewayUrl: () => "https://gateway.example",
				getAuthKey: () => "gw-fixture-store-key",
			});

			await adapter.installApp(CHARCARD_ID, { purchaseIfNeeded: false });
			expect(loadConfig()?.installedWebApps).toEqual([CHARCARD_ID]);
			expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
				`https://gateway.example/v1/apps/entitlements/${CHARCARD_ID}`,
				{ headers: { "X-AnyLLM-Key": "Bearer gw-fixture-store-key" } },
			);
		},
	);

	it.each([
		["empty body", {}],
		["null body", null],
		["unverified grant", { app_id: CHARCARD_ID, status: "GRANTED" }],
		["other app", { ...charcardGrant, app_id: "land.naia.slides", entitled: true }],
		["other artifact", {
			...charcardGrant,
			artifact: { ...charcardGrant.artifact, manifest: { id: "land.naia.slides", version: "0.1.0" } },
		}],
		["mismatched snapshot version", { ...charcardGrant, version: "0.2.0" }],
		["mismatched artifact path", { ...charcardGrant, download_path: "/artifact" }],
		["invalid artifact digest", { ...charcardGrant, artifact: { ...charcardGrant.artifact, sha256: "invalid" } }],
		["unverified artifact signature metadata", { ...charcardGrant, artifact: { ...charcardGrant.artifact, signature: "" } }],
		["invalid artifact size", { ...charcardGrant, artifact: { ...charcardGrant.artifact, size: 0 } }],
		["missing verification time", { ...charcardGrant, verified_at: undefined }],
		["expired", { ...charcardGrant, status: "EXPIRED", active: true }],
		["revoked", { ...charcardGrant, status: "REVOKED" }],
		["refunded", { ...charcardGrant, status: "REFUNDED", entitled: true }],
		["legacy permission for another app", { app_id: "land.naia.slides", entitled: true }],
	])("rejects %s in both entitlement checks", async (_label, payload) => {
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: async () => jsonResponse(200, payload),
			getGatewayUrl: () => "https://gateway.example",
			getAuthKey: () => "gw-fixture-store-key",
		});
		await expect(adapter.checkEntitlement(CHARCARD_ID)).resolves.toBe(false);
		await expect(adapter.installApp(CHARCARD_ID, { purchaseIfNeeded: false }))
			.rejects.toMatchObject({ code: "not_entitled" });
		expect(loadConfig()).toBeNull();
	});

	it.each([403, 404])(
		"keeps the direct bundled app available but rejects a signed-in store link on HTTP %s",
		async (status) => {
			const adapter = new WebHttpAppStoreAdapter({
				stage1HostedCatalog: true,
				fetchImpl: async () => jsonResponse(status, { detail: "Entitlement not found" }),
				getAuthKey: () => "gw-fixture-store-key",
			});
			await expect(adapter.checkEntitlement(CHARCARD_ID)).resolves.toBe(true);
			await expect(adapter.installApp(CHARCARD_ID, { purchaseIfNeeded: false }))
				.rejects.toMatchObject({ code: "not_entitled" });
			expect(loadConfig()).toBeNull();
		},
	);

	it("rejects an expired account session from a store link and preserves the direct bundled app", async () => {
		const onUnauthorized = vi.fn();
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: async () => jsonResponse(401, { detail: "Token expired" }),
			getAuthKey: () => "gw-fixture-store-key",
			onUnauthorized,
		});
		await expect(adapter.checkEntitlement(CHARCARD_ID)).resolves.toBe(true);
		await expect(adapter.installApp(CHARCARD_ID, { purchaseIfNeeded: false }))
			.rejects.toMatchObject({ code: "unauthorized", status: 401 });
		expect(onUnauthorized).toHaveBeenCalledTimes(2);
		expect(loadConfig()).toBeNull();
	});

	it.each([{ entitled: true }, { active: true }, { data: { active: true } }])(
		"keeps the legacy entitlement response working (%#)",
		async (payload) => {
			const adapter = new WebHttpAppStoreAdapter({
				fetchImpl: async () => jsonResponse(200, payload),
				getAuthKey: () => "gw-fixture-store-key",
			});
			await expect(adapter.checkEntitlement(CHARCARD_ID, { requireExplicit: true })).resolves.toBe(true);
		},
	);

	it("installs an explicitly owned app from a link without purchasing", async () => {
		const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
			jsonResponse(200, { data: { entitled: true } }),
		);
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl,
			getGatewayUrl: () => "https://gateway.example",
			getAuthKey: () => "gw-test-entitlement-key",
		});
		await adapter.installApp("land.naia.paid", { purchaseIfNeeded: false });
		expect(loadConfig()?.installedWebApps).toContain("land.naia.paid");
		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(String(fetchImpl.mock.calls[0][0])).toContain("/v1/apps/entitlements/");
	});

	it("merges live api-dev Stage-1 4-app catalog (/hosted-apps/*), overrides ieumoffice coming_soon -> v0.2.0, excludes Stage-2 apps, and enforces opaque sandbox", async () => {
		const { resolveInstalledAppSandboxAttr } = await import(
			"../../apps/generic-installed/GenericInstalledApp"
		);
		const liveApiDevPayload = {
			data: [
				{
					app_id: "land.naia.slides",
					version: "0.1.2",
					price_credits: "0.000000",
					status: null,
					hosted_entry_url: null,
					manifest: { name: "Slides" },
				},
				{
					app_id: "land.naia.cafelua-tarot",
					version: "0.1.3",
					price_credits: "0.000000",
					status: null,
					hosted_entry_url: null,
					manifest: { name: "Cafelua Tarot" },
				},
				{
					app_id: "land.naia.ieumoffice",
					version: "0.1.0",
					price_credits: "3000.000000",
					status: null,
					hosted_entry_url: null,
					manifest: { name: "IeumOffice", status: "coming_soon" },
				},
				{
					app_id: "land.naia.blackjack",
					version: "0.2.0",
					price_credits: "0.000000",
					manifest: { name: "Blackjack", status: "coming_soon" },
				},
				{
					app_id: "land.naia.nts-edu-helper",
					version: "0.1.3",
					price_credits: "0.000000",
					manifest: { name: "Edu Helper", status: "coming_soon" },
				},
			],
		};

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async () =>
				jsonResponse(200, liveApiDevPayload),
			) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
		});

		const catalog = await adapter.listCatalog();
		expect(catalog.map((c) => c.appId)).toEqual([
			"land.naia.charcard",
			"land.naia.slides",
			"land.naia.ieumoffice",
			"land.naia.cafelua-tarot",
			"land.naia.cloud-drive-sync",
			"land.naia.studio",
		]);

		const ieum = catalog.find((c) => c.appId === "land.naia.ieumoffice")!;
		expect(ieum.version).toBe("0.2.0");
		expect((ieum.manifest as { status?: string }).status).toBe("active");
		expect(ieum.priceCredits).toBe(3000);
		expect(ieum.hostedEntryUrl).toBe(
			"https://dev.naia.land/hosted-apps/ieumoffice/index.html",
		);

		const tarot = catalog.find((c) => c.appId === "land.naia.cafelua-tarot")!;
		expect(tarot.version).toBe("0.1.5");
		expect(tarot.hostedEntryUrl).toBe(
			"https://dev.naia.land/hosted-apps/cafelua-tarot/index.html",
		);

		// Default installed manifests include all 4 Stage-1 mini-apps even when unauthenticated
		const manifests = await adapter.listInstalledManifests();
		expect(manifests.map((m) => m.id)).toEqual([
			"land.naia.charcard",
			"land.naia.slides",
			"land.naia.ieumoffice",
			"land.naia.cafelua-tarot",
		]);
		for (const m of manifests) {
			const resolvedSrc = adapter.resolveFrameSrc(m.htmlEntry!);
			expect(resolvedSrc.startsWith("https://dev.naia.land/hosted-apps/")).toBe(
				true,
			);
			const sandboxAttr = resolveInstalledAppSandboxAttr(resolvedSrc, true);
			expect(sandboxAttr).not.toContain("allow-same-origin");
			expect(sandboxAttr).toContain("allow-scripts");
		}

		// Non-/hosted-apps/ paths on shellOrigin are still strictly rejected!
		expect(() =>
			adapter.resolveFrameSrc("https://dev.naia.land/app/index.html"),
		).toThrow(AppStoreHttpError);
	});

	it("prefixes Stage-1 hosted app URLs with the shell base path (dev.naia.land/app)", async () => {
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async () =>
				jsonResponse(200, { data: [] }),
			) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
			getShellBasePath: () => "/app/",
		});

		const catalog = await adapter.listCatalog();
		const slides = catalog.find((c) => c.appId === "land.naia.slides")!;
		expect(slides.hostedEntryUrl).toBe(
			"https://dev.naia.land/app/hosted-apps/naia-slides/index.html",
		);
		for (const m of await adapter.listInstalledManifests()) {
			expect(
				adapter
					.resolveFrameSrc(m.htmlEntry!)
					.startsWith("https://dev.naia.land/app/hosted-apps/"),
			).toBe(true);
		}
		expect(() =>
			adapter.resolveFrameSrc(
				"https://dev.naia.land/hosted-apps/naia-slides/index.html",
			),
		).toThrow();
	});

	it("R40 uses the bundled character-card detail even when a catalog URL omits /app", async () => {
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async () => jsonResponse(200, { data: [{
				app_id: "land.naia.charcard",
				version: "1.0.0",
				price_credits: 0,
				hosted_entry_url: "https://shell.example/hosted-apps/naia-charcard/index.html",
				manifest: { name: "Character Card" },
			}] })) as unknown as typeof fetch,
			getGatewayUrl: () => "https://gate.example",
			getShellOrigin: () => "https://shell.example",
			getShellBasePath: () => "/app/",
		});
		const card = (await adapter.listInstalledManifests()).find((app) => app.id === "land.naia.charcard");
		expect(card?.htmlEntry).toBe("https://shell.example/app/hosted-apps/naia-charcard/index.html");
	});

	it("recovers via recoverWebAuthOn401 and retries listEntitlements once with fresh key on HTTP 401 in web mode", async () => {
		resetPortalSyncGuardForTests();
		vi.mocked(invoke).mockResolvedValue(undefined);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-stale-store-token-001");
		const portalFetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			if (String(input) === PORTAL_WEB_KEY_ENDPOINT) {
				return new Response(
					JSON.stringify({ key: "gw-fresh-store-token-002", userId: "user-store" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ data: [] }), { status: 200 });
		});

		const authHeaders: string[] = [];
		const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const header = ((init?.headers ?? {}) as Record<string, string>)["X-AnyLLM-Key"];
			authHeaders.push(header);
			if (header === "Bearer gw-stale-store-token-001") {
				return jsonResponse(401, { detail: "Token revoked" });
			}
			return jsonResponse(200, {
				data: [{ app_id: "land.naia.slides", entitled: true }],
			});
		});

		const onUnauthorized = vi.fn();
		const adapter = new WebHttpAppStoreAdapter({
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			onUnauthorized,
		});

		const list = await adapter.listEntitlements();
		expect(list).toEqual([{ appId: "land.naia.slides", entitled: true }]);
		expect(authHeaders).toEqual([
			"Bearer gw-stale-store-token-001",
			"Bearer gw-fresh-store-token-002",
		]);
		expect(onUnauthorized).not.toHaveBeenCalled();
		expect(
			portalFetchSpy.mock.calls.filter(([url]) => String(url) === PORTAL_WEB_KEY_ENDPOINT),
		).toHaveLength(1);
		resetPortalSyncGuardForTests();
	});

	it("recovers via recoverWebAuthOn401 and retries checkEntitlement once, and throws cleanly on second 401 without loop", async () => {
		resetPortalSyncGuardForTests();
		vi.mocked(invoke).mockResolvedValue(undefined);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-stale-ent-token-001");
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			if (String(input) === PORTAL_WEB_KEY_ENDPOINT) {
				return new Response(
					JSON.stringify({ key: "gw-fresh-ent-token-002", userId: "user-store" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ data: [] }), { status: 200 });
		});

		const fetchOkAfterRetry = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const header = ((init?.headers ?? {}) as Record<string, string>)["X-AnyLLM-Key"];
			if (header === "Bearer gw-stale-ent-token-001") {
				return jsonResponse(401, { detail: "Token revoked" });
			}
			return jsonResponse(200, { entitled: true });
		});
		const onUnauthorized = vi.fn();
		const adapter = new WebHttpAppStoreAdapter({
			fetchImpl: fetchOkAfterRetry as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			onUnauthorized,
		});

		await expect(adapter.checkEntitlement("land.naia.slides")).resolves.toBe(true);
		expect(fetchOkAfterRetry).toHaveBeenCalledTimes(2);
		expect(onUnauthorized).not.toHaveBeenCalled();

		// Second scenario: retry also returns 401 -> throws unauthorized cleanly without infinite loop
		resetPortalSyncGuardForTests();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-stale-ent-token-003");
		const always401 = vi.fn(async () => jsonResponse(401, { detail: "Still unauthorized" }));
		const adapter2 = new WebHttpAppStoreAdapter({
			fetchImpl: always401 as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			onUnauthorized,
		});

		await expect(adapter2.checkEntitlement("land.naia.slides")).rejects.toMatchObject({
			code: "unauthorized",
			status: 401,
		});
		expect(always401).toHaveBeenCalledTimes(2);
		expect(onUnauthorized).toHaveBeenCalledTimes(1);
		resetPortalSyncGuardForTests();
	});

	it("resolves ordinary hosted apps under /app/ when shell runs at /app/ with default BASE_URL /", async () => {
		const prevPath = window.location.pathname;
		window.history.replaceState(null, "", "/app/");
		try {
			const adapter = new WebHttpAppStoreAdapter({
				stage1HostedCatalog: true,
				fetchImpl: vi.fn(async () => jsonResponse(404, {})) as unknown as typeof fetch,
				getGatewayUrl: () => "https://api-dev.naia.land",
				getShellOrigin: () => window.location.origin,
				getPortalBaseUrl: () => "",
			});
			const catalog = await adapter.listCatalog();
			const slides = catalog.find((c) => c.appId === "land.naia.slides");
			expect(slides?.hostedEntryUrl).toBe(
				`${window.location.origin}/app/hosted-apps/naia-slides/index.html`,
			);
		} finally {
			window.history.replaceState(null, "", prevPath || "/");
		}
	});

	it("enforces fail-closed paid entitlement, signed ZIP-only artifact verification, strict catalog/grant match, granted permissions only, single 401 recovery, account-switch guard, and no double charge for land.naia.llm-atlas", async () => {
		const { webcrypto } = await import("node:crypto");
		const { strToU8, zipSync } = await import("fflate");
		const toB64 = (bytes: Uint8Array) => {
			let s = "";
			for (const b of bytes) s += String.fromCharCode(b);
			return btoa(s);
		};
		const signPayload = async (bytes: Uint8Array, privateKey: CryptoKey) => {
			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			const digest = new Uint8Array(await webcrypto.subtle.digest("SHA-256", copy));
			const sha256 = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
			const sig = new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, privateKey, digest));
			return { sha256, signature: `ed25519:${toB64(sig)}` };
		};
		const kp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
		const pubB64 = toB64(new Uint8Array(await webcrypto.subtle.exportKey("raw", kp.publicKey)));
		const html = '<!doctype html><html><head><title>Atlas</title></head><body><h1>LLM 아틀라스</h1></body></html>';
		const htmlBytes = strToU8(html);
		const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#0b96b6"/></svg>';
		const atlasId = "land.naia.llm-atlas";
		const manifest = {
			id: atlasId,
			name: "LLM Atlas",
			version: "0.2.0",
			manifest_version: 2,
			entry: "index.html",
			iconUrl: "icon.svg",
			permissions: ["locale", "storage"],
		};
		const zipBytes = zipSync(
			{
				"app.json": strToU8(JSON.stringify(manifest)),
				"icon.svg": strToU8(iconSvg),
				"index.html": htmlBytes,
			},
			{ level: 6 },
		);
		const signedZip = await signPayload(zipBytes, kp.privateKey);
		const signedRawHtml = await signPayload(htmlBytes, kp.privateKey);
		const product = {
			app_id: atlasId,
			version: "0.2.0",
			price_credits: "1500",
			manifest,
		};
		const makeGrant = (signed: { sha256: string; signature: string }, size: number, m = manifest) => ({
			app_id: atlasId,
			status: "GRANTED",
			version: "0.2.0",
			download_path: `/v1/apps/entitlements/${atlasId}/artifact`,
			verified_at: new Date().toISOString(),
			artifact: {
				sha256: signed.sha256,
				signature: signed.signature,
				size,
				manifest: m,
			},
		});

		let purchases = 0;
		let artifactHits = 0;
		let authMode:
			| "ok"
			| "stale-then-ok"
			| "revoked"
			| "corrupt"
			| "bare-entitled"
			| "wrong-content-type"
			| "raw-html-signed-as-zip"
			| "account-switch-midflight" = "ok";
		let currentPrice: string | number = "1500";
		let currentCatalogManifest: Record<string, unknown> = manifest;
		resetPortalSyncGuardForTests();
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			if (String(input) === PORTAL_WEB_KEY_ENDPOINT) {
				return new Response(
					JSON.stringify({ key: "gw-fresh-atlas-token-999", userId: "atlas-user" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), { status: 404 });
		});

		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const headers = (init?.headers ?? {}) as Record<string, string>;
			const auth = headers["X-AnyLLM-Key"];
			if (url.endsWith("/v1/apps/products")) {
				return jsonResponse(200, {
					data: [{ ...product, price_credits: currentPrice, manifest: currentCatalogManifest }],
				});
			}
			if (url.endsWith("/v1/apps/purchases")) {
				purchases += 1;
				return jsonResponse(201, { status: "COMPLETED" });
			}
			if (url.endsWith(`/v1/apps/entitlements/${atlasId}/artifact`)) {
				artifactHits += 1;
				expect(init?.cache).toBe("no-store");
				expect(init?.credentials).toBe("omit");
				expect(auth).toMatch(/^Bearer gw-/);
				if (authMode === "stale-then-ok" && auth === "Bearer gw-stale-atlas-token-001") {
					return new Response("unauthorized", { status: 401 });
				}
				if (authMode === "account-switch-midflight") {
					localStorage.setItem("naia-remote-user-id", "atlas-user-B");
					return new Response(new Uint8Array(zipBytes), {
						status: 200,
						headers: { "Content-Type": "application/zip" },
					});
				}
				if (authMode === "wrong-content-type") {
					return new Response(new Uint8Array(zipBytes), {
						status: 200,
						headers: { "Content-Type": "text/html; charset=utf-8" },
					});
				}
				if (authMode === "raw-html-signed-as-zip") {
					return new Response(new Uint8Array(htmlBytes), {
						status: 200,
						headers: { "Content-Type": "application/zip" },
					});
				}
				const payload =
					authMode === "corrupt"
						? (() => {
								const bad = new Uint8Array(zipBytes);
								bad[12] ^= 0xff;
								return bad;
							})()
						: new Uint8Array(zipBytes);
				return new Response(payload, { status: 200, headers: { "Content-Type": "application/zip" } });
			}
			if (url.endsWith(`/v1/apps/entitlements/${atlasId}`)) {
				if (authMode === "stale-then-ok" && auth === "Bearer gw-stale-atlas-token-001") {
					return jsonResponse(401, { detail: "expired" });
				}
				if (authMode === "revoked") return jsonResponse(404, { detail: "not found" });
				if (authMode === "bare-entitled") return jsonResponse(200, { entitled: true });
				if (authMode === "raw-html-signed-as-zip") {
					return jsonResponse(200, makeGrant(signedRawHtml, htmlBytes.byteLength));
				}
				return jsonResponse(200, makeGrant(signedZip, zipBytes.byteLength));
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
			getAppSigningPublicKey: () => pubB64,
		});

		// 1. Logged-out: zero access, zero artifact hits
		await expect(adapter.checkEntitlement(atlasId)).rejects.toMatchObject({ code: "auth_required" });
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({ code: "auth_required" });
		expect(artifactHits).toBe(0);

		// 2. Non-paying / revoked: fail closed, never auto-purchase
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-valid-atlas-token-123");
		localStorage.setItem("naia-remote-user-id", "atlas-user-A");
		authMode = "revoked";
		await expect(adapter.installApp(atlasId)).rejects.toMatchObject({ code: "not_entitled" });
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({ code: "not_entitled" });
		expect(purchases).toBe(0);
		expect(artifactHits).toBe(0);

		// 3. Bare { entitled: true } rejected for paid store-only app
		authMode = "bare-entitled";
		await expect(adapter.checkEntitlement(atlasId)).resolves.toBe(false);

		// 4. Negative price rejected (fail closed), while 0 Cr free verified ZIP is allowed
		authMode = "ok";
		currentPrice = "-1";
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({ code: "not_entitled" });
		currentPrice = "0";
		const freeLoaded = await adapter.loadPaidAppArtifact(atlasId);
		expect(freeLoaded.html).toContain("LLM 아틀라스");
		expect(freeLoaded.tools).toEqual([]);
		currentPrice = "1500";

		// 5. Catalog permissions wider than signed grant manifest -> fail closed!
		currentCatalogManifest = { ...manifest, permissions: ["locale", "storage", "model.ask", "speech"] };
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({
			code: "artifact_verification_failed",
		});
		saveConfig({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", installedWebApps: [atlasId] });
		await expect(adapter.listInstalledManifests()).resolves.not.toContainEqual(
			expect.objectContaining({ id: atlasId }),
		);
		currentCatalogManifest = manifest;

		// 6. Wrong Content-Type (text/html instead of application/zip) rejected
		authMode = "wrong-content-type";
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({
			code: "artifact_verification_failed",
		});

		// 7. Raw HTML bytes signed as ZIP rejected (no raw HTML fallback)
		authMode = "raw-html-signed-as-zip";
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({
			code: "artifact_verification_failed",
		});

		// 8. Corrupt ZIP artifact rejected (digest mismatch)
		authMode = "corrupt";
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toThrow(/size|SHA-256|digest/i);

		// 9. Account switch mid-flight rejected
		authMode = "account-switch-midflight";
		localStorage.setItem("naia-remote-user-id", "atlas-user-A");
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({
			code: "unauthorized",
		});

		// 10. Valid 401 recovery + owned ZIP load returns granted permissions only
		authMode = "stale-then-ok";
		localStorage.setItem("naia-remote-user-id", "atlas-user");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-stale-atlas-token-001");
		const loaded = await adapter.loadPaidAppArtifact(atlasId);
		expect(loaded.html).toContain("LLM 아틀라스");
		expect(loaded.version).toBe("0.2.0");
		expect(loaded.permissions).toEqual(["locale", "storage"]);
		expect(loaded.html).not.toContain("gw-fresh-atlas-token-999");
		expect(purchases).toBe(0);

		// 11. listInstalledManifests marks paidArtifactOnly with granted permissions only, no static URL, no pre-ZIP signature trust, and no catalog tools
		authMode = "ok";
		currentCatalogManifest = {
			...manifest,
			tools: [{ name: "skill_catalog_only", description: "must never be trusted" }],
		};
		saveConfig({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", installedWebApps: [atlasId] });
		await expect(adapter.loadPaidAppArtifact(atlasId)).rejects.toMatchObject({
			code: "artifact_verification_failed",
		});
		const rejectedWithCatalogTools = await adapter.listInstalledManifests();
		expect(rejectedWithCatalogTools.find((m) => m.id === atlasId)).toBeUndefined();

		currentCatalogManifest = manifest;
		const installed = await adapter.listInstalledManifests();
		const atlasManifest = installed.find((m) => m.id === atlasId);
		expect(atlasManifest).toBeDefined();
		expect(atlasManifest?.htmlEntry).toBeUndefined();
		expect(atlasManifest?.paidArtifactOnly).toBe(true);
		expect(atlasManifest?.keepAlive).toBe(false);
		expect(atlasManifest?.permissions).toEqual(["locale", "storage"]);
		expect(atlasManifest?.store_signature_verified).toBe(false);
		expect(atlasManifest?.tools ?? []).toEqual([]);
		resetPortalSyncGuardForTests();
	});

	it("never marks a paid app store_signature_verified or exposes tools in listInstalledManifests even when catalog and grant manifest both declare tools (ZIP not yet verified)", async () => {
		const atlasId = "land.naia.llm-atlas";
		const tools = [{ name: "skill_atlas_unverified", description: "unverified before ZIP check" }];
		const manifestWithTools = {
			id: atlasId,
			name: "LLM Atlas",
			version: "0.2.0",
			manifest_version: 2,
			entry: "index.html",
			iconUrl: "icon.svg",
			permissions: ["locale", "storage"],
			tools,
		};
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-valid-atlas-token-123");
		localStorage.setItem("naia-remote-user-id", "atlas-user-A");
		saveConfig({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", installedWebApps: [atlasId] });

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/apps/products")) {
					return jsonResponse(200, {
						data: [{ app_id: atlasId, version: "0.2.0", price_credits: "1500", manifest: manifestWithTools }],
					});
				}
				if (url.endsWith(`/v1/apps/entitlements/${atlasId}`)) {
					return jsonResponse(200, {
						app_id: atlasId,
						status: "GRANTED",
						version: "0.2.0",
						download_path: `/v1/apps/entitlements/${atlasId}/artifact`,
						verified_at: new Date().toISOString(),
						artifact: {
							sha256: "a".repeat(64),
							signature: `ed25519:${"A".repeat(86)}==`,
							size: 1234,
							manifest: manifestWithTools,
						},
					});
				}
				return jsonResponse(404, {});
			}) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
		});

		const installed = await adapter.listInstalledManifests();
		const atlasManifest = installed.find((m) => m.id === atlasId);
		expect(atlasManifest).toBeDefined();
		expect(atlasManifest?.store_signature_verified).toBe(false);
		expect(atlasManifest?.tools ?? []).toEqual([]);
	});

	it("sends a valid Idempotency-Key header (>= 8 chars) on POST /v1/apps/purchases", async () => {
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-idempotency-key-token-123");
		let capturedKey: string | undefined;
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).endsWith("/v1/apps/purchases") && init?.method === "POST") {
				const headers = (init.headers ?? {}) as Record<string, string>;
				capturedKey = headers["Idempotency-Key"];
				return jsonResponse(201, { ok: true });
			}
			return jsonResponse(404, {});
		});
		const adapter = new WebHttpAppStoreAdapter({
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
		});

		await adapter.purchaseApp("lab.ludex.yeoul-madi-studio");
		expect(typeof capturedKey).toBe("string");
		expect((capturedKey ?? "").length).toBeGreaterThanOrEqual(8);
	});

	it("claims a 0 Cr free store app via allowFreeClaim with Idempotency-Key and re-verifies entitlement before saving", async () => {
		const appId = "lab.ludex.yeoul-madi-studio";
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-free-claim-token-123");
		let entitled = false;
		const purchaseKeys: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url === "https://api-dev.naia.land/v1/apps/products") {
				return jsonResponse(200, {
					data: [
						{
							app_id: appId,
							version: "0.1.0",
							price_credits: "0.000000",
							manifest: { id: appId, name: "Yeoul Madi 3D Studio", version: "0.1.0" },
						},
					],
				});
			}
			if (url === `https://api-dev.naia.land/v1/apps/entitlements/${appId}`) {
				if (!entitled) return jsonResponse(404, { detail: "Entitlement not found" });
				return jsonResponse(200, {
					app_id: appId,
					status: "GRANTED",
					version: "0.1.0",
					download_path: `/v1/apps/entitlements/${appId}/artifact`,
					verified_at: "2026-12-27T00:00:00.000Z",
					artifact: {
						sha256: "b".repeat(64),
						signature: `ed25519:${"B".repeat(86)}==`,
						size: 4096,
						manifest: { id: appId, version: "0.1.0" },
					},
				});
			}
			if (url === "https://api-dev.naia.land/v1/apps/purchases" && method === "POST") {
				const headers = (init?.headers ?? {}) as Record<string, string>;
				const key = headers["Idempotency-Key"];
				if (!key || key.length < 8) {
					return jsonResponse(422, { detail: "Missing Idempotency-Key" });
				}
				purchaseKeys.push(key);
				entitled = true;
				return jsonResponse(201, { status: "COMPLETED", credits_paid: "0.000000" });
			}
			return jsonResponse(404, {});
		});

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
		});

		await adapter.installApp(appId, { purchaseIfNeeded: false, allowFreeClaim: true });
		expect(purchaseKeys).toHaveLength(1);
		expect(purchaseKeys[0].length).toBeGreaterThanOrEqual(8);
		expect(loadConfig()?.installedWebApps).toContain(appId);
	});

	it("claims land.naia.llm-atlas when authoritative gateway price is 0.000000 and rejects without purchasing when price > 0", async () => {
		const atlasId = "land.naia.llm-atlas";
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-atlas-claim-token-123");
		const manifest = {
			id: atlasId,
			name: "LLM Atlas",
			version: "0.2.0",
			manifest_version: 2,
			entry: "index.html",
			iconUrl: "icon.svg",
			permissions: ["locale", "storage"],
		};

		// Case 1: authoritative gateway price is 0.000000 -> claims and saves
		let atlasEntitled = false;
		let freePurchaseCount = 0;
		const freeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/apps/products")) {
				return jsonResponse(200, {
					data: [{ app_id: atlasId, version: "0.2.0", price_credits: "0.000000", manifest }],
				});
			}
			if (url.endsWith(`/v1/apps/entitlements/${atlasId}`)) {
				if (!atlasEntitled) return jsonResponse(404, { detail: "Not entitled" });
				return jsonResponse(200, {
					app_id: atlasId,
					status: "GRANTED",
					version: "0.2.0",
					download_path: `/v1/apps/entitlements/${atlasId}/artifact`,
					verified_at: "2026-12-27T00:00:00.000Z",
					artifact: {
						sha256: "c".repeat(64),
						signature: `ed25519:${"C".repeat(86)}==`,
						size: 2048,
						manifest,
					},
				});
			}
			if (url.endsWith("/v1/apps/purchases") && init?.method === "POST") {
				freePurchaseCount += 1;
				atlasEntitled = true;
				return jsonResponse(201, { status: "COMPLETED" });
			}
			return jsonResponse(404, {});
		});

		const freeAdapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: freeFetch as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
		});
		await freeAdapter.installApp(atlasId, { purchaseIfNeeded: false, allowFreeClaim: true });
		expect(freePurchaseCount).toBe(1);
		expect(loadConfig()?.installedWebApps).toContain(atlasId);

		// Case 2: authoritative gateway price is 2000 -> rejects with ZERO purchase calls
		localStorage.clear();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-atlas-paid-token-123");
		let paidPurchaseCount = 0;
		const paidFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/apps/products")) {
				return jsonResponse(200, {
					data: [{ app_id: atlasId, version: "0.2.0", price_credits: "2000", manifest }],
				});
			}
			if (url.endsWith(`/v1/apps/entitlements/${atlasId}`)) {
				return jsonResponse(404, { detail: "Not entitled" });
			}
			if (url.endsWith("/v1/apps/purchases") && init?.method === "POST") {
				paidPurchaseCount += 1;
				return jsonResponse(201, { status: "COMPLETED" });
			}
			return jsonResponse(404, {});
		});
		const paidAdapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: paidFetch as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
		});
		await expect(
			paidAdapter.installApp(atlasId, { purchaseIfNeeded: false, allowFreeClaim: true }),
		).rejects.toMatchObject({ code: "not_entitled" });
		expect(paidPurchaseCount).toBe(0);
		expect(loadConfig()).toBeNull();
	});

	it("never auto-purchases a paid general store app even when allowFreeClaim is true, and stays fail-closed when allowFreeClaim is omitted", async () => {
		const paidId = "land.naia.paid";
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-paid-guard-token-123");
		let purchaseCalls = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/apps/products")) {
				return jsonResponse(200, {
					data: [
						{
							app_id: paidId,
							version: "1.0.0",
							price_credits: "1000",
							manifest: { id: paidId, name: "Paid App", version: "1.0.0" },
						},
					],
				});
			}
			if (url.endsWith(`/v1/apps/entitlements/${paidId}`)) {
				return jsonResponse(404, { detail: "Not entitled" });
			}
			if (url.endsWith("/v1/apps/purchases") && init?.method === "POST") {
				purchaseCalls += 1;
				return jsonResponse(201, { status: "COMPLETED" });
			}
			return jsonResponse(404, {});
		});

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
		});

		await expect(
			adapter.installApp(paidId, { purchaseIfNeeded: false, allowFreeClaim: true }),
		).rejects.toMatchObject({ code: "not_entitled" });
		expect(purchaseCalls).toBe(0);

		// Without allowFreeClaim, fails closed immediately with only entitlement check (zero product/purchase calls)
		fetchMock.mockClear();
		await expect(
			adapter.installApp("lab.ludex.yeoul-madi-studio", { purchaseIfNeeded: false }),
		).rejects.toMatchObject({ code: "not_entitled" });
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(String(fetchMock.mock.calls[0][0])).toContain("/v1/apps/entitlements/");
		expect(purchaseCalls).toBe(0);
	});

	it("readHostedPackageExtras parses validated tools from same-origin app.json and enforces security caps", async () => {
		const wordEntry = "https://dev.naia.land/hosted-apps/naia-word/index.html";
		const validManifest = {
			id: "land.naia.word",
			tools: [
				{
					name: "skill_word_get_outline",
					description: "Get document outline",
					parameters: { type: "object", properties: {} },
					tier: 0,
				},
				{
					name: "skill_word_replace_text",
					description: "Replace text",
					parameters: {
						type: "object",
						properties: { targetText: { type: "string" } },
						required: ["targetText"],
					},
					tier: 99, // clamped to 2
				},
				{
					name: "skill_word_default_tier",
					description: "Uses default tier 1",
				},
				// Invalid entries that must be filtered out:
				{ name: "skill_open_app", description: "Shell reserved spoof" },
				{ name: "skill_youtube_bgm", description: "Shell reserved spoof" },
				{ name: "skill_blackjack_tutor", description: "Legacy reserved spoof" },
				{ name: "not_a_skill", description: "Missing skill_ prefix" },
				{ name: "skill_UPPER", description: "Uppercase rejected" },
				{ name: "skill_word_too_long_desc", description: "x".repeat(501) },
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/app.json")) {
				return jsonResponse(200, validManifest);
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const extras = await readHostedPackageExtras(
			fetchMock,
			wordEntry,
			"land.naia.word",
		);
		expect(extras.tools).toEqual([
			{
				name: "skill_word_get_outline",
				description: "Get document outline",
				parameters: { type: "object", properties: {} },
				tier: 0,
			},
			{
				name: "skill_word_replace_text",
				description: "Replace text",
				parameters: {
					type: "object",
					properties: { targetText: { type: "string" } },
					required: ["targetText"],
				},
				tier: 2,
			},
			{
				name: "skill_word_default_tier",
				description: "Uses default tier 1",
				tier: 1,
			},
		]);

		// Rejects meta.id mismatch
		const mismatch = await readHostedPackageExtras(
			fetchMock,
			wordEntry,
			"land.naia.other",
		);
		expect(mismatch).toEqual({});

		// Excludes paid store-only apps without even fetching
		const paidFetch = vi.fn() as unknown as typeof fetch;
		const paidExtras = await readHostedPackageExtras(
			paidFetch,
			"https://dev.naia.land/hosted-apps/llm-atlas/index.html",
			"land.naia.llm-atlas",
		);
		expect(paidExtras).toEqual({});
		expect(paidFetch).not.toHaveBeenCalled();

		// Enforces max 24 tools cap
		const thirtyTools = Array.from({ length: 30 }, (_, idx) => ({
			name: `skill_word_tool_${String(idx).padStart(2, "0")}`,
			description: `Tool ${idx}`,
			tier: -5,
		}));
		const parsed = parseHostedAppTools(thirtyTools);
		expect(parsed).toHaveLength(24);
		expect(parsed[0].tier).toBe(0);

		// Rejects app.json larger than 128 KB
		const hugeBody = JSON.stringify({
			id: "land.naia.word",
			padding: "a".repeat(130 * 1024),
			tools: [{ name: "skill_word_get_outline", description: "ok" }],
		});
		const hugeFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			text: async () => hugeBody,
			json: async () => JSON.parse(hugeBody),
		})) as unknown as typeof fetch;
		expect(
			await readHostedPackageExtras(hugeFetch, wordEntry, "land.naia.word"),
		).toEqual({});
	});

	it("WebHttpAppStoreAdapter.listInstalledManifests propagates hosted app.json tools and store_signature_verified=true for land.naia.word", async () => {
		const wordId = "land.naia.word";
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			installedWebApps: [wordId],
		});
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-valid-word-token-123");

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/apps/products")) {
					return jsonResponse(200, {
						data: [
							{
								app_id: wordId,
								version: "0.3.0",
								price_credits: 0,
								hosted_entry_url:
									"https://dev.naia.land/hosted-apps/naia-word/index.html",
								manifest: {
									id: wordId,
									name: "Naia Word",
									version: "0.3.0",
									manifest_version: 2,
								},
							},
						],
					});
				}
				if (url.endsWith(`/v1/apps/entitlements/${wordId}`)) {
					return jsonResponse(200, { app_id: wordId, entitled: true });
				}
				if (url === "https://dev.naia.land/hosted-apps/naia-word/app.json") {
					return jsonResponse(200, {
						id: wordId,
						tools: [
							{
								name: "skill_word_get_outline",
								description: "Read document outline",
								parameters: { type: "object", properties: {} },
								tier: 0,
							},
						],
					});
				}
				return jsonResponse(404, {});
			}) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api-dev.naia.land",
			getShellOrigin: () => "https://dev.naia.land",
		});

		const manifests = await adapter.listInstalledManifests();
		const wordManifest = manifests.find((m) => m.id === wordId);
		expect(wordManifest).toBeDefined();
		expect(wordManifest?.store_signature_verified).toBe(true);
		expect(wordManifest?.tools).toEqual([
			{
				name: "skill_word_get_outline",
				description: "Read document outline",
				parameters: { type: "object", properties: {} },
				tier: 0,
			},
		]);
	});

	it("preserves additionalProperties: false through readHostedPackageExtras for validateAppToolParameters and rejects non-boolean additionalProperties", async () => {
		const wordEntry = "https://dev.naia.land/hosted-apps/naia-word/index.html";
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/app.json")) {
				return jsonResponse(200, {
					id: "land.naia.word",
					tools: [
						{
							name: "skill_word_strict_args",
							description: "Strict schema tool",
							parameters: {
								type: "object",
								additionalProperties: false,
								required: ["query"],
								properties: {
									query: { type: "string", minLength: 1 },
								},
							},
							tier: 0,
						},
						{
							name: "skill_word_bad_additional_props_str",
							description: "Invalid additionalProperties string",
							parameters: {
								type: "object",
								additionalProperties: "false",
								properties: {},
							},
						},
						{
							name: "skill_word_bad_additional_props_obj",
							description: "Invalid additionalProperties object",
							parameters: {
								type: "object",
								additionalProperties: { type: "string" },
								properties: {},
							},
						},
					],
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const extras = await readHostedPackageExtras(
			fetchMock,
			wordEntry,
			"land.naia.word",
		);
		expect(extras.tools).toHaveLength(1);
		const strictTool = extras.tools![0];
		expect(strictTool.name).toBe("skill_word_strict_args");
		expect(strictTool.parameters?.additionalProperties).toBe(false);

		expect(validateAppToolParameters(strictTool, { query: "ok" })).toBeNull();
		expect(
			validateAppToolParameters(strictTool, {
				query: "ok",
				unexpected: 123,
			}),
		).toContain("Unknown tool argument: unexpected");
	});
});
