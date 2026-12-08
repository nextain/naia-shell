// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	resolveRuntimeGatewayUrl,
	resolveRuntimeWebBaseUrl,
} from "../config";
import { NAIA_INSTANCE_URLS } from "../naia-instance-urls";
import { setWebAssetsModeForTests } from "../web-runtime/web-assets";
import { getWebLoginBaseUrl } from "../web-runtime/web-auth";

const originalLocation = window.location;

function setWindowLocation(urlString: string) {
	const parsed = new URL(urlString);
	Object.defineProperty(window, "location", {
		configurable: true,
		value: {
			href: parsed.href,
			origin: parsed.origin,
			protocol: parsed.protocol,
			hostname: parsed.hostname,
			pathname: parsed.pathname,
			search: parsed.search,
			hash: parsed.hash,
		},
	});
}

function restoreWindowLocation() {
	Object.defineProperty(window, "location", {
		configurable: true,
		value: originalLocation,
	});
}

function setTauriInternals(present: boolean) {
	const win = window as unknown as Record<string, unknown>;
	if (present) {
		win.__TAURI_INTERNALS__ = { invoke: vi.fn() };
	} else {
		delete win.__TAURI_INTERNALS__;
	}
}

describe("runtime-dev-urls (Bug A)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		setTauriInternals(false);
		restoreWindowLocation();
		vi.unstubAllEnvs();
	});

	describe("resolveRuntimeGatewayUrl", () => {
		it("resolves dev.naia.land and <slug>.dev.naia.land to api-dev.naia.land even in prod-built web bundles", () => {
			setWebAssetsModeForTests(true);
			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://dev.naia.land/app/"),
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.dev.api);

			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://alpha.dev.naia.land/"),
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.dev.api);
		});

		it("overrides conflicting prod VITE_NAIA_GATEWAY_URL on dev.naia.land but honors explicit devGatewayUrl", () => {
			setWebAssetsModeForTests(true);
			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://dev.naia.land/app/"),
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: NAIA_INSTANCE_URLS.prod.api,
				}),
			).toBe(NAIA_INSTANCE_URLS.dev.api);

			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://dev.naia.land/app/"),
					instanceMode: "prod",
					devGatewayUrl: "https://custom-dev-api.naia.land/",
					gatewayUrl: NAIA_INSTANCE_URLS.prod.api,
				}),
			).toBe("https://custom-dev-api.naia.land");
		});

		it("resolves dev.naia.land to api-dev.naia.land in web mode even when __TAURI_INTERNALS__ shim is installed", () => {
			setWebAssetsModeForTests(true);
			setTauriInternals(true);
			setWindowLocation("https://dev.naia.land/app/");

			expect(
				resolveRuntimeGatewayUrl({
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.dev.api);
		});

		it("preserves prod gateway for www.naia.land and <slug>.naia.land", () => {
			setWebAssetsModeForTests(true);
			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://www.naia.land/app/"),
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.prod.api);

			expect(
				resolveRuntimeGatewayUrl({
					location: new URL("https://alpha.naia.land/"),
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.prod.api);
		});

		it("preserves desktop Tauri build-time gateway resolution when not in web mode", () => {
			setWebAssetsModeForTests(false);
			setTauriInternals(true);
			setWindowLocation("https://dev.naia.land/app/");

			expect(
				resolveRuntimeGatewayUrl({
					instanceMode: "prod",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.prod.api);

			expect(
				resolveRuntimeGatewayUrl({
					instanceMode: "dev",
					devGatewayUrl: "",
					gatewayUrl: "",
				}),
			).toBe(NAIA_INSTANCE_URLS.dev.api);
		});
	});

	describe("resolveRuntimeWebBaseUrl with __TAURI_INTERNALS__ in web mode", () => {
		it("ignores Phase-A __TAURI_INTERNALS__ shim in web mode and resolves dev.naia.land / <slug>.dev.naia.land", () => {
			setWebAssetsModeForTests(true);
			setTauriInternals(true);

			setWindowLocation("https://dev.naia.land/app/");
			expect(
				resolveRuntimeWebBaseUrl({ fallback: NAIA_INSTANCE_URLS.prod.web }),
			).toBe(NAIA_INSTANCE_URLS.dev.web);

			setWindowLocation("https://alpha.dev.naia.land/");
			expect(
				resolveRuntimeWebBaseUrl({ fallback: NAIA_INSTANCE_URLS.prod.web }),
			).toBe(NAIA_INSTANCE_URLS.dev.web);

			setWindowLocation("https://www.naia.land/app/");
			expect(
				resolveRuntimeWebBaseUrl({ fallback: NAIA_INSTANCE_URLS.dev.web }),
			).toBe(NAIA_INSTANCE_URLS.prod.web);

			setWindowLocation("https://alpha.naia.land/");
			expect(
				resolveRuntimeWebBaseUrl({ fallback: NAIA_INSTANCE_URLS.dev.web }),
			).toBe(NAIA_INSTANCE_URLS.prod.web);
		});

		it("still treats __TAURI_INTERNALS__ as desktop Tauri when not in web mode", () => {
			setWebAssetsModeForTests(false);
			setTauriInternals(true);
			setWindowLocation("https://dev.naia.land/app/");

			expect(
				resolveRuntimeWebBaseUrl({ fallback: NAIA_INSTANCE_URLS.prod.web }),
			).toBe(NAIA_INSTANCE_URLS.prod.web);
		});
	});

	describe("getWebLoginBaseUrl", () => {
		it("returns https://dev.naia.land on dev.naia.land and <slug>.dev.naia.land even with prod build env", () => {
			setWebAssetsModeForTests(true);
			setTauriInternals(true);
			vi.stubEnv("VITE_NAIA_WEB_BASE_URL", "https://www.naia.land");

			setWindowLocation("https://dev.naia.land/app/");
			expect(getWebLoginBaseUrl()).toBe(NAIA_INSTANCE_URLS.dev.web);

			setWindowLocation("https://alpha.dev.naia.land/");
			expect(getWebLoginBaseUrl()).toBe(NAIA_INSTANCE_URLS.dev.web);
		});

		it("returns https://www.naia.land on www.naia.land and <slug>.naia.land when no env override is set", () => {
			setWebAssetsModeForTests(true);
			setTauriInternals(true);

			setWindowLocation("https://www.naia.land/app/");
			expect(getWebLoginBaseUrl()).toBe(NAIA_INSTANCE_URLS.prod.web);

			setWindowLocation("https://alpha.naia.land/");
			expect(getWebLoginBaseUrl()).toBe(NAIA_INSTANCE_URLS.prod.web);
		});

		it("still honors explicit envOverride parameter over runtime host", () => {
			setWebAssetsModeForTests(true);
			setWindowLocation("https://dev.naia.land/app/");
			expect(getWebLoginBaseUrl("https://custom.naia.land/")).toBe(
				"https://custom.naia.land",
			);
		});
	});
});
