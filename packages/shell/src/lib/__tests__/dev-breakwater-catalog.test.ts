// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	DEV_BREAKWATER_APP_ID,
	DEV_BREAKWATER_SLUG,
	STAGE1_HOSTED_BY_ID,
	STAGE1_HOSTED_MINI_APPS,
	buildDevBreakwaterAppSpec,
	buildStage1HostedMiniApps,
	buildStage1ShortSlugToId,
	isDevBreakwaterEnabled,
} from "../app-catalog";
import { STAGE1_SHORT_SLUG_TO_ID } from "../app-catalog-ids";
import { WebHttpAppStoreAdapter } from "../app-store-adapter";

describe("DEV-only Breakwater (Callsign N) Stage-1 catalog gating", () => {
	it.each(["0.2.0", "0.2.1", "0.2.2"])("keeps the local %s game permission-free", (version) => {
		const spec = buildDevBreakwaterAppSpec({ name: "Callsign N", version });
		expect(spec.appId).toBe("land.naia.breakwater");
		expect(spec.hostedSlug).toBe("naia-breakwater");
		expect(spec.manifest.permissions).toEqual([]);
		expect(spec.manifest.version).toBe(version);
		expect(spec.forceVersion).toBe(true);
		if (version === "0.2.2") {
			expect(spec.manifest.descriptions?.ko).toContain("작전 제안");
			expect(spec.manifest.descriptions?.en).toContain("briefing");
		}
		if (version === "0.2.1") {
			expect(spec.manifest.descriptions?.en).toContain("hangar");
		}
	});

	it("excludes land.naia.breakwater by default in PROD builds", () => {
		expect(isDevBreakwaterEnabled("")).toBe(false);
		expect(isDevBreakwaterEnabled(undefined)).toBe(false);
		expect(isDevBreakwaterEnabled("0")).toBe(false);
		expect(isDevBreakwaterEnabled("1")).toBe(true);
		expect(isDevBreakwaterEnabled("true")).toBe(true);

		expect(
			STAGE1_HOSTED_MINI_APPS.some((s) => s.appId === DEV_BREAKWATER_APP_ID),
		).toBe(false);
		expect(STAGE1_HOSTED_BY_ID.has(DEV_BREAKWATER_APP_ID)).toBe(false);
		expect(STAGE1_SHORT_SLUG_TO_ID.has(DEV_BREAKWATER_SLUG)).toBe(false);
	});

	it("includes land.naia.breakwater (Callsign N) when DEV flag is enabled and syncs short slugs", () => {
		const devApps = buildStage1HostedMiniApps({ enableDevBreakwater: true });
		const devSlugs = buildStage1ShortSlugToId(true);

		expect(devSlugs.size).toBe(devApps.length);
		expect(devSlugs.get(DEV_BREAKWATER_SLUG)).toBe(DEV_BREAKWATER_APP_ID);

		const spec = devApps.find((s) => s.appId === DEV_BREAKWATER_APP_ID);
		expect(spec).toBeDefined();
		expect(spec).toMatchObject({
			appId: "land.naia.breakwater",
			hostedSlug: "naia-breakwater",
			version: "0.1.3",
			defaultPriceCredits: 0,
			freeWithoutLogin: true,
			forceVersion: true,
			manifest: {
				id: "land.naia.breakwater",
				name: "Callsign N",
				names: { ko: "Callsign N", en: "Callsign N" },
				icon: "⚓",
				version: "0.1.3",
				manifest_version: 2,
				permissions: ["model.ask", "speech", "locale", "storage"],
				keepAlive: true,
			},
		});
	});

	it("supports custom version and metadata overrides from build-time app.json propagation", () => {
		const spec = buildDevBreakwaterAppSpec({
			version: "0.2.0-rc1",
			name: "Callsign N Next",
			names: { ko: "콜사인 N", en: "Callsign N Next" },
			description: "Custom build description",
		});
		expect(spec.version).toBe("0.2.0-rc1");
		expect(spec.manifest.version).toBe("0.2.0-rc1");
		expect(spec.manifest.name).toBe("Callsign N Next");
		expect(spec.manifest.names).toEqual({
			ko: "콜사인 N",
			en: "Callsign N Next",
		});
		expect(spec.manifest.description).toBe("Custom build description");
	});

	it("configures Callsign N 0.2.0 with zero permissions and Korean/English battle descriptions", () => {
		const spec = buildDevBreakwaterAppSpec({ version: "0.2.0" });
		expect(spec.version).toBe("0.2.0");
		expect(spec.manifest.version).toBe("0.2.0");
		expect(spec.manifest.name).toBe("Callsign N");
		expect(spec.manifest.permissions).toEqual([]);
		expect(spec.manifest.description).toBe(
			"제7부두에서 호위기로 수송선의 길을 열고 현무로 수문을 방어하는 1인용 3D 전투입니다.",
		);
		expect(spec.manifest.descriptions).toEqual({
			ko: "제7부두에서 호위기로 수송선의 길을 열고 현무로 수문을 방어하는 1인용 3D 전투입니다.",
			en: "Play a solo 3D battle at Pier Seven. Escort the transport or defend the gate as ONYX.",
		});
	});

	it("resolves /app/hosted-apps/naia-breakwater/index.html when DEV Breakwater is enabled", () => {
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			getShellOrigin: () => "https://dev.naia.land",
			getShellBasePath: () => "/app/",
			getPortalBaseUrl: () => "",
			getAuthKey: () => undefined,
		});
		const spec = buildDevBreakwaterAppSpec();
		const entryUrl = `https://dev.naia.land/app/hosted-apps/${spec.hostedSlug}/index.html`;
		expect(adapter.resolveFrameSrc(entryUrl)).toBe(entryUrl);
	});
});
