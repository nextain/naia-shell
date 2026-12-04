// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as configModule from "../config";

type ResolveRuntimeWebBaseUrl = (opts?: {
	location?: Pick<Location, "protocol" | "hostname" | "origin"> | null;
	fallback?: string;
	isTauri?: boolean;
}) => string;

function getResolveRuntimeWebBaseUrl(): ResolveRuntimeWebBaseUrl {
	const fn = (
		configModule as unknown as {
			resolveRuntimeWebBaseUrl?: ResolveRuntimeWebBaseUrl;
		}
	).resolveRuntimeWebBaseUrl;
	expect(typeof fn).toBe("function");
	return fn as ResolveRuntimeWebBaseUrl;
}

describe("no-hardcoded-web-urls-20261204", () => {
	describe("resolveRuntimeWebBaseUrl", () => {
		it("returns runtime origin https://dev.naia.land when running on https://dev.naia.land/visual-agent/alpha", () => {
			const resolveRuntimeWebBaseUrl = getResolveRuntimeWebBaseUrl();
			const url = new URL("https://dev.naia.land/visual-agent/alpha");
			expect(
				resolveRuntimeWebBaseUrl({
					location: url,
					fallback: "https://www.naia.land",
				}),
			).toBe("https://dev.naia.land");
		});

		it("normalizes <slug>.dev.naia.land subdomain to https://dev.naia.land", () => {
			const resolveRuntimeWebBaseUrl = getResolveRuntimeWebBaseUrl();
			const url = new URL("https://alpha.dev.naia.land/");
			expect(
				resolveRuntimeWebBaseUrl({
					location: url,
					fallback: "https://www.naia.land",
				}),
			).toBe("https://dev.naia.land");
		});

		it("normalizes <slug>.naia.land subdomain to https://www.naia.land and preserves www/localhost origins", () => {
			const resolveRuntimeWebBaseUrl = getResolveRuntimeWebBaseUrl();
			expect(
				resolveRuntimeWebBaseUrl({
					location: new URL("https://alpha.naia.land/"),
					fallback: "https://dev.naia.land",
				}),
			).toBe("https://www.naia.land");
			expect(
				resolveRuntimeWebBaseUrl({
					location: new URL("https://www.naia.land/app"),
					fallback: "https://dev.naia.land",
				}),
			).toBe("https://www.naia.land");
			expect(
				resolveRuntimeWebBaseUrl({
					location: new URL("http://localhost:5173/app"),
					fallback: "https://www.naia.land",
				}),
			).toBe("http://localhost:5173");
		});

		it("falls back to explicit/build base URL in Tauri and non-HTTP environments", () => {
			const resolveRuntimeWebBaseUrl = getResolveRuntimeWebBaseUrl();
			expect(
				resolveRuntimeWebBaseUrl({
					location: {
						protocol: "tauri:",
						hostname: "localhost",
						origin: "tauri://localhost",
					},
					fallback: "https://www.naia.land",
				}),
			).toBe("https://www.naia.land");

			expect(
				resolveRuntimeWebBaseUrl({
					location: {
						protocol: "tauri:",
						hostname: "localhost",
						origin: "tauri://localhost",
					},
					fallback: "https://dev.naia.land/",
				}),
			).toBe("https://dev.naia.land");

			expect(
				resolveRuntimeWebBaseUrl({
					location: new URL("http://tauri.localhost/"),
					fallback: "https://www.naia.land",
				}),
			).toBe("https://www.naia.land");

			expect(
				resolveRuntimeWebBaseUrl({
					location: new URL("http://localhost:1420/"),
					fallback: "https://dev.naia.land",
					isTauri: true,
				}),
			).toBe("https://dev.naia.land");

			expect(
				resolveRuntimeWebBaseUrl({
					location: {
						protocol: "file:",
						hostname: "",
						origin: "null",
					},
					fallback: "https://www.naia.land",
				}),
			).toBe("https://www.naia.land");

			expect(
				resolveRuntimeWebBaseUrl({
					location: null,
					fallback: "https://www.naia.land",
				}),
			).toBe("https://www.naia.land");
		});
	});

	describe("no literal hardcoded naia.land URLs in target files", () => {
		const HARDCODED_NAIA_URL_RE = /["'`]https:\/\/(?:www\.)?naia\.land(?:\/[^"'`]*)?["'`]/gu;

		it("LocalBridgeSettingsSection.tsx has 0 hardcoded https://www.naia.land or https://naia.land literals", () => {
			const filePath = resolve(
				__dirname,
				"../../components/LocalBridgeSettingsSection.tsx",
			);
			const source = readFileSync(filePath, "utf8");
			const matches = source.match(HARDCODED_NAIA_URL_RE) ?? [];
			expect(matches).toEqual([]);
			expect(source).toContain('naiaWebUrl("download", NAIA_WEB_BASE_URL)');
		});

		it("slide-presenter-iframe-bridge.ts has 0 hardcoded https://www.naia.land or https://naia.land literals", () => {
			const filePath = resolve(
				__dirname,
				"../slide-presenter-iframe-bridge.ts",
			);
			const source = readFileSync(filePath, "utf8");
			const matches = source.match(HARDCODED_NAIA_URL_RE) ?? [];
			expect(matches).toEqual([]);
			expect(source).toContain("NAIA_WEB_BASE_URL");
		});
	});
});
