import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

interface StagedNativePlugin {
	name: string;
	platform: "android" | "ios";
	sourceRelativePath: string;
	destRelativePath: string;
}

interface StageCapacitorModule {
	ANDROID_VOICE_PLUGIN_SRC_REL: string;
	ANDROID_VOICE_PLUGIN_DEST_REL: string;
	IOS_VOICE_PLUGIN_SRC_REL: string;
	IOS_VOICE_PLUGIN_DEST_REL: string;
	ANDROID_LAN_PLUGIN_SRC_REL: string;
	ANDROID_LAN_PLUGIN_DEST_REL: string;
	IOS_LAN_PLUGIN_SRC_REL: string;
	IOS_LAN_PLUGIN_DEST_REL: string;
	createCapacitorStagingPlan: (options: Record<string, unknown>) => {
		preservesShellPackageJson: boolean;
		capacitorConfig: {
			server?: { androidScheme?: string; iosScheme?: string };
			android?: { allowMixedContent?: boolean };
		};
		bridgeConfig: { voiceEnabled: boolean };
		nativePlugins: StagedNativePlugin[];
		lanBridgePlugin: StagedNativePlugin;
	};
	stageCapacitorApp: (options: Record<string, unknown>) => {
		applied: boolean;
		plan: {
			preservesShellPackageJson: boolean;
			capacitorConfig: {
				server?: { androidScheme?: string; iosScheme?: string };
				android?: { allowMixedContent?: boolean };
			};
			bridgeConfig: { voiceEnabled: boolean };
			nativePlugins: StagedNativePlugin[];
			lanBridgePlugin: StagedNativePlugin;
		};
	};
}

const REPO_ROOT = resolve(import.meta.dirname, "../../../../../..");
const SHELL_ROOT = resolve(REPO_ROOT, "packages/shell");
const MANIFEST_SCRIPT = resolve(
	SHELL_ROOT,
	"scripts/generate-bundle-manifest.mjs",
);
const STAGE_SCRIPT = resolve(SHELL_ROOT, "scripts/stage-capacitor-app.mjs");

async function loadStageModule(): Promise<StageCapacitorModule> {
	return (await import(
		pathToFileURL(STAGE_SCRIPT).href
	)) as StageCapacitorModule;
}

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function createDistWithManifest(): string {
	const distDir = createTempDir("naia-stage-dist-");
	mkdirSync(join(distDir, "assets"), { recursive: true });
	writeFileSync(
		join(distDir, "index.html"),
		"<!doctype html><html><head><title>Naia</title></head><body><div id='root'></div></body></html>",
		"utf8",
	);
	writeFileSync(
		join(distDir, "assets", "app.js"),
		"export const ready = true;\n",
		"utf8",
	);

	execFileSync(
		process.execPath,
		[
			MANIFEST_SCRIPT,
			"--out-dir",
			distDir,
			"--target",
			"mobile",
			"--release-tag",
			"v0.1.0-slice3b-test",
			"--git-sha",
			"fa16780cbd75b2ce32674e6ca66893213443b43e",
			"--built-at",
			"2026-12-31T02:00:00Z",
			"--shell-version",
			"0.1.0",
			"--min-bridge-version",
			"2.0.0",
		],
		{ cwd: SHELL_ROOT, stdio: "pipe" },
	);

	return distDir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("stage-capacitor-app native voice plugin staging", () => {
	it("stages NaiaVoiceAudioPlugin.kt for Android when voiceEnabled is true (land.naia.app)", async () => {
		const {
			ANDROID_VOICE_PLUGIN_DEST_REL,
			ANDROID_VOICE_PLUGIN_SRC_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const stageDir = createTempDir("naia-stage-android-app-");

		const result = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});

		expect(result.applied).toBe(true);
		expect(result.plan.preservesShellPackageJson).toBe(true);
		expect(result.plan.nativePlugins).toEqual([
			{
				name: "NaiaVoiceAudio",
				platform: "android",
				sourceRelativePath: ANDROID_VOICE_PLUGIN_SRC_REL,
				destRelativePath: ANDROID_VOICE_PLUGIN_DEST_REL,
			},
		]);

		const destPath = join(stageDir, ANDROID_VOICE_PLUGIN_DEST_REL);
		expect(existsSync(destPath)).toBe(true);
		expect(readFileSync(destPath, "utf8")).toContain(
			'@CapacitorPlugin(name = "NaiaVoiceAudio")',
		);
	});

	it("stages NaiaVoiceAudioPlugin.swift for iOS when voiceEnabled is true (land.naia.app)", async () => {
		const {
			IOS_VOICE_PLUGIN_DEST_REL,
			IOS_VOICE_PLUGIN_SRC_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const stageDir = createTempDir("naia-stage-ios-app-");

		const result = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});

		expect(result.applied).toBe(true);
		expect(result.plan.nativePlugins).toEqual([
			{
				name: "NaiaVoiceAudio",
				platform: "ios",
				sourceRelativePath: IOS_VOICE_PLUGIN_SRC_REL,
				destRelativePath: IOS_VOICE_PLUGIN_DEST_REL,
			},
		]);

		const destPath = join(stageDir, IOS_VOICE_PLUGIN_DEST_REL);
		expect(existsSync(destPath)).toBe(true);
		expect(readFileSync(destPath, "utf8")).toContain(
			'public let jsName = "NaiaVoiceAudio"',
		);
	});

	it("stages NaiaVoiceAudioPlugin.kt for land.naia.word Android", async () => {
		const { ANDROID_VOICE_PLUGIN_DEST_REL, stageCapacitorApp } =
			await loadStageModule();
		const distDir = createDistWithManifest();
		const stageDir = createTempDir("naia-stage-android-word-");

		const result = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.word",
			appName: "Naia Word",
		});

		expect(result.plan.bridgeConfig.voiceEnabled).toBe(true);
		expect(result.plan.nativePlugins).toHaveLength(1);
		expect(existsSync(join(stageDir, ANDROID_VOICE_PLUGIN_DEST_REL))).toBe(true);
	});

	it("strictly omits NaiaVoiceAudioPlugin when voiceEnabled is false (io.naia.team Android & iOS)", async () => {
		const {
			ANDROID_VOICE_PLUGIN_DEST_REL,
			IOS_VOICE_PLUGIN_DEST_REL,
			createCapacitorStagingPlan,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const androidStageDir = createTempDir("naia-stage-android-team-");
		const iosStageDir = createTempDir("naia-stage-ios-team-");

		const androidPlan = createCapacitorStagingPlan({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
			flagSecureAndroid: true,
		});
		expect(androidPlan.bridgeConfig.voiceEnabled).toBe(false);
		expect(androidPlan.nativePlugins).toEqual([]);

		const androidResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
			flagSecureAndroid: true,
		});
		expect(androidResult.applied).toBe(true);
		expect(
			existsSync(join(androidStageDir, ANDROID_VOICE_PLUGIN_DEST_REL)),
		).toBe(false);

		const iosResult = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
		});
		expect(iosResult.applied).toBe(true);
		expect(iosResult.plan.nativePlugins).toEqual([]);
		expect(existsSync(join(iosStageDir, IOS_VOICE_PLUGIN_DEST_REL))).toBe(
			false,
		);
	});

	it("removes stale staged NaiaVoiceAudioPlugin when reusing a staging dir for voiceEnabled=false (Android & iOS)", async () => {
		const {
			ANDROID_VOICE_PLUGIN_DEST_REL,
			IOS_VOICE_PLUGIN_DEST_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();

		// Android reuse-directory regression
		const androidStageDir = createTempDir("naia-stage-reuse-android-");
		const androidPluginPath = join(
			androidStageDir,
			ANDROID_VOICE_PLUGIN_DEST_REL,
		);

		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});
		expect(existsSync(androidPluginPath)).toBe(true);

		const androidTeamResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
			flagSecureAndroid: true,
		});
		expect(androidTeamResult.applied).toBe(true);
		expect(androidTeamResult.plan.bridgeConfig.voiceEnabled).toBe(false);
		expect(androidTeamResult.plan.nativePlugins).toEqual([]);
		expect(existsSync(androidPluginPath)).toBe(false);

		// iOS reuse-directory regression
		const iosStageDir = createTempDir("naia-stage-reuse-ios-");
		const iosPluginPath = join(iosStageDir, IOS_VOICE_PLUGIN_DEST_REL);

		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});
		expect(existsSync(iosPluginPath)).toBe(true);

		const iosTeamResult = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
		});
		expect(iosTeamResult.applied).toBe(true);
		expect(iosTeamResult.plan.bridgeConfig.voiceEnabled).toBe(false);
		expect(iosTeamResult.plan.nativePlugins).toEqual([]);
		expect(existsSync(iosPluginPath)).toBe(false);
	});

	it("stages NaiaLanBridgePlugin for Android and iOS while preserving androidScheme=https and allowMixedContent=false", async () => {
		const {
			ANDROID_LAN_PLUGIN_DEST_REL,
			ANDROID_LAN_PLUGIN_SRC_REL,
			IOS_LAN_PLUGIN_DEST_REL,
			IOS_LAN_PLUGIN_SRC_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const androidStageDir = createTempDir("naia-stage-lan-android-");
		const iosStageDir = createTempDir("naia-stage-lan-ios-");

		const androidResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});

		expect(androidResult.applied).toBe(true);
		expect(androidResult.plan.capacitorConfig.server?.androidScheme).toBe(
			"https",
		);
		expect(androidResult.plan.capacitorConfig.android?.allowMixedContent).toBe(
			false,
		);
		expect(androidResult.plan.lanBridgePlugin).toEqual({
			name: "NaiaLanBridge",
			platform: "android",
			sourceRelativePath: ANDROID_LAN_PLUGIN_SRC_REL,
			destRelativePath: ANDROID_LAN_PLUGIN_DEST_REL,
		});
		const androidLanPath = join(androidStageDir, ANDROID_LAN_PLUGIN_DEST_REL);
		expect(existsSync(androidLanPath)).toBe(true);
		expect(readFileSync(androidLanPath, "utf8")).toContain(
			'@CapacitorPlugin(name = "NaiaLanBridge")',
		);

		const iosResult = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
		});

		expect(iosResult.applied).toBe(true);
		expect(iosResult.plan.lanBridgePlugin).toEqual({
			name: "NaiaLanBridge",
			platform: "ios",
			sourceRelativePath: IOS_LAN_PLUGIN_SRC_REL,
			destRelativePath: IOS_LAN_PLUGIN_DEST_REL,
		});
		const iosLanPath = join(iosStageDir, IOS_LAN_PLUGIN_DEST_REL);
		expect(existsSync(iosLanPath)).toBe(true);
		expect(readFileSync(iosLanPath, "utf8")).toContain(
			'public let jsName = "NaiaLanBridge"',
		);
	});
});
