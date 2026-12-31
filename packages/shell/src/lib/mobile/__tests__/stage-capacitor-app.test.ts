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
	ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL: string;
	ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL: string;
	ANDROID_EXT_BRIDGE_TEST_SRC_REL: string;
	ANDROID_EXT_BRIDGE_TEST_DEST_REL: string;
	ANDROID_EXT_SHARE_PROVIDER_SRC_REL: string;
	ANDROID_EXT_SHARE_PROVIDER_DEST_REL: string;
	IOS_EXT_BRIDGE_PLUGIN_SRC_REL: string;
	IOS_EXT_BRIDGE_PLUGIN_DEST_REL: string;
	IOS_EXT_BRIDGE_TEST_SRC_REL: string;
	IOS_EXT_BRIDGE_TEST_DEST_REL: string;
	ANDROID_EXT_FILE_PATHS_XML_REL: string;
	ANDROID_FILE_PATHS_XML_REL: string;
	IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL: string;
	patchAndroidManifestFileProvider: (xml: string) => string;
	patchAndroidFilePathsXml: (xml: string) => string;
	patchAndroidAppBuildGradle: (gradleContent: string) => string;
	renderIosBridgeViewControllerSwift: (options?: {
		includeLanPlugin?: boolean;
		includeExtBridgePlugin?: boolean;
		includeVoicePlugin?: boolean;
	}) => string;
	patchIosMainStoryboard: (storyboardXml: string) => string;
	patchAndroidMainActivityPlugins: (
		source: string,
		options?: {
			isKotlin?: boolean;
			includeLanPlugin?: boolean;
			includeExtBridgePlugin?: boolean;
			includeVoicePlugin?: boolean;
		},
	) => string;
	patchIosXcodePbxproj: (
		pbxprojContent: string,
		options?: {
			includeLanPlugin?: boolean;
			includeExtBridgePlugin?: boolean;
			includeVoicePlugin?: boolean;
		},
	) => string;
	createCapacitorStagingPlan: (options: Record<string, unknown>) => {
		preservesShellPackageJson: boolean;
		capacitorConfig: {
			packageClassList?: string[];
			server?: { androidScheme?: string; iosScheme?: string };
			android?: { allowMixedContent?: boolean };
		};
		bridgeConfig: { voiceEnabled: boolean };
		nativePlugins: StagedNativePlugin[];
		lanBridgePlugin: StagedNativePlugin;
		extBridgePlugin: StagedNativePlugin;
		extShareFileProvider: StagedNativePlugin | null;
		extBridgeNativeTest: StagedNativePlugin;
	};
	stageCapacitorApp: (options: Record<string, unknown>) => {
		applied: boolean;
		plan: {
			preservesShellPackageJson: boolean;
			capacitorConfig: {
				packageClassList?: string[];
				server?: { androidScheme?: string; iosScheme?: string };
				android?: { allowMixedContent?: boolean };
			};
			bridgeConfig: { voiceEnabled: boolean };
			nativePlugins: StagedNativePlugin[];
			lanBridgePlugin: StagedNativePlugin;
			extBridgePlugin: StagedNativePlugin;
			extShareFileProvider: StagedNativePlugin | null;
			extBridgeNativeTest: StagedNativePlugin;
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
	it("stages NaiaVoiceAudioPlugin.java for Android when voiceEnabled is true (land.naia.app) and removes stale .kt files", async () => {
		const {
			ANDROID_LAN_PLUGIN_DEST_REL,
			ANDROID_VOICE_PLUGIN_DEST_REL,
			ANDROID_VOICE_PLUGIN_SRC_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const stageDir = createTempDir("naia-stage-android-app-");

		// Pre-populate stale .kt files to verify cleanup
		const staleLanKt = join(
			stageDir,
			"android/app/src/main/java/land/naia/capacitor/lan/NaiaLanBridgePlugin.kt",
		);
		const staleVoiceKt = join(
			stageDir,
			"android/app/src/main/java/land/naia/capacitor/voice/NaiaVoiceAudioPlugin.kt",
		);
		mkdirSync(
			join(stageDir, "android/app/src/main/java/land/naia/capacitor/lan"),
			{ recursive: true },
		);
		mkdirSync(
			join(stageDir, "android/app/src/main/java/land/naia/capacitor/voice"),
			{ recursive: true },
		);
		writeFileSync(staleLanKt, "// stale kt\n", "utf8");
		writeFileSync(staleVoiceKt, "// stale kt\n", "utf8");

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
		expect(ANDROID_VOICE_PLUGIN_SRC_REL.endsWith(".java")).toBe(true);
		expect(ANDROID_VOICE_PLUGIN_DEST_REL.endsWith(".java")).toBe(true);
		expect(ANDROID_LAN_PLUGIN_DEST_REL.endsWith(".java")).toBe(true);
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
		const voiceSrc = readFileSync(destPath, "utf8");
		expect(voiceSrc).toContain("package land.naia.capacitor.voice;");
		expect(voiceSrc).toContain('@CapacitorPlugin(name = "NaiaVoiceAudio")');
		expect(voiceSrc).toContain("public class NaiaVoiceAudioPlugin extends Plugin");

		// Zero .kt files remain
		expect(existsSync(staleLanKt)).toBe(false);
		expect(existsSync(staleVoiceKt)).toBe(false);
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

	it("stages NaiaVoiceAudioPlugin.java for land.naia.word Android", async () => {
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
		const androidLanSrc = readFileSync(androidLanPath, "utf8");
		expect(androidLanSrc).toContain("package land.naia.capacitor.lan;");
		expect(androidLanSrc).toContain('@CapacitorPlugin(name = "NaiaLanBridge")');
		expect(androidLanSrc).toContain(
			"public class NaiaLanBridgePlugin extends Plugin",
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
		expect(readFileSync(iosLanPath, "utf8")).toContain("CAPBridgedPlugin");
	});

	it("registers Android MainActivity.java and MainActivity.kt plugins BEFORE super.onCreate idempotently and removes voice when voiceEnabled=false", async () => {
		const { stageCapacitorApp } = await loadStageModule();
		const distDir = createDistWithManifest();

		// 1. Java MainActivity fixture (empty Capacitor BridgeActivity subclass)
		const javaStageDir = createTempDir("naia-stage-android-java-");
		const javaMainPath = join(
			javaStageDir,
			"android/app/src/main/java/land/naia/app/MainActivity.java",
		);
		mkdirSync(join(javaStageDir, "android/app/src/main/java/land/naia/app"), {
			recursive: true,
		});
		writeFileSync(
			javaMainPath,
			[
				"package land.naia.app;",
				"",
				"import com.getcapacitor.BridgeActivity;",
				"",
				"public class MainActivity extends BridgeActivity {}",
				"",
			].join("\n"),
			"utf8",
		);

		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: javaStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});

		const patchedJava1 = readFileSync(javaMainPath, "utf8");
		expect(patchedJava1).toContain("import android.os.Bundle;");
		expect(patchedJava1).toContain(
			"import land.naia.capacitor.lan.NaiaLanBridgePlugin;",
		);
		expect(patchedJava1).toContain(
			"import land.naia.capacitor.voice.NaiaVoiceAudioPlugin;",
		);
		const lanIdxJava = patchedJava1.indexOf(
			"registerPlugin(NaiaLanBridgePlugin.class);",
		);
		const voiceIdxJava = patchedJava1.indexOf(
			"registerPlugin(NaiaVoiceAudioPlugin.class);",
		);
		const superIdxJava = patchedJava1.indexOf(
			"super.onCreate(savedInstanceState);",
		);
		expect(lanIdxJava).toBeGreaterThan(-1);
		expect(voiceIdxJava).toBeGreaterThan(-1);
		expect(superIdxJava).toBeGreaterThan(lanIdxJava);
		expect(superIdxJava).toBeGreaterThan(voiceIdxJava);

		// Re-stage with voiceEnabled: true -> idempotent
		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: javaStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});
		expect(readFileSync(javaMainPath, "utf8")).toBe(patchedJava1);

		// Re-stage with voiceEnabled: false -> keeps LAN, removes Voice
		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: javaStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: false,
		});
		const patchedJavaNoVoice = readFileSync(javaMainPath, "utf8");
		expect(patchedJavaNoVoice).toContain(
			"import land.naia.capacitor.lan.NaiaLanBridgePlugin;",
		);
		expect(patchedJavaNoVoice).toContain(
			"registerPlugin(NaiaLanBridgePlugin.class);",
		);
		expect(patchedJavaNoVoice).not.toContain("NaiaVoiceAudioPlugin");

		// 2. Kotlin MainActivity fixture
		const ktStageDir = createTempDir("naia-stage-android-kt-");
		const ktMainPath = join(
			ktStageDir,
			"android/app/src/main/java/io/naia/team/MainActivity.kt",
		);
		mkdirSync(join(ktStageDir, "android/app/src/main/java/io/naia/team"), {
			recursive: true,
		});
		writeFileSync(
			ktMainPath,
			[
				"package io.naia.team",
				"",
				"import com.getcapacitor.BridgeActivity",
				"",
				"class MainActivity : BridgeActivity()",
				"",
			].join("\n"),
			"utf8",
		);

		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: ktStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
		});
		const patchedKt = readFileSync(ktMainPath, "utf8");
		expect(patchedKt).toContain("import android.os.Bundle");
		expect(patchedKt).toContain(
			"import land.naia.capacitor.lan.NaiaLanBridgePlugin",
		);
		expect(patchedKt).not.toContain("NaiaVoiceAudioPlugin");
		const lanIdxKt = patchedKt.indexOf(
			"registerPlugin(NaiaLanBridgePlugin::class.java)",
		);
		const superIdxKt = patchedKt.indexOf("super.onCreate(savedInstanceState)");
		expect(lanIdxKt).toBeGreaterThan(-1);
		expect(superIdxKt).toBeGreaterThan(lanIdxKt);
	});

	it("registers iOS plugins via NaiaBridgeViewController.swift, Main.storyboard, and project.pbxproj surviving cap copy/sync", async () => {
		const {
			IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL,
			IOS_LAN_PLUGIN_DEST_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const iosStageDir = createTempDir("naia-stage-ios-pbxproj-");
		const pbxprojPath = join(
			iosStageDir,
			"ios/App/App.xcodeproj/project.pbxproj",
		);
		const storyboardPath = join(
			iosStageDir,
			"ios/App/App/Base.lproj/Main.storyboard",
		);
		const iosCapConfigPath = join(iosStageDir, "ios/App/App/capacitor.config.json");
		const bridgeVcPath = join(iosStageDir, IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL);

		mkdirSync(join(iosStageDir, "ios/App/App.xcodeproj"), { recursive: true });
		mkdirSync(join(iosStageDir, "ios/App/App/Base.lproj"), { recursive: true });
		writeFileSync(
			iosCapConfigPath,
			JSON.stringify({ appId: "land.naia.app", packageClassList: [] }, null, 2),
			"utf8",
		);
		writeFileSync(
			storyboardPath,
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0">',
				"    <scenes>",
				'        <scene sceneID="tne-QT-ifu">',
				"            <objects>",
				'                <viewController id="BYZ-38-t0r" customClass="CAPBridgeViewController" customModule="Capacitor" sceneMemberID="viewController"/>',
				"            </objects>",
				"        </scene>",
				"    </scenes>",
				"</document>",
				"",
			].join("\n"),
			"utf8",
		);
		writeFileSync(
			pbxprojPath,
			[
				"// !$*UTF8*$!",
				"{",
				"\tobjects = {",
				"/* Begin PBXBuildFile section */",
				"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
				"/* End PBXBuildFile section */",
				"/* Begin PBXFileReference section */",
				'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
				"/* End PBXFileReference section */",
				"/* Begin PBXGroup section */",
				"\t\t504EC3061FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXGroup;",
				"\t\t\tchildren = (",
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
				"\t\t\t);",
				"\t\t\tpath = App;",
				'\t\t\tsourceTree = "<group>";',
				"\t\t};",
				"/* End PBXGroup section */",
				"/* Begin PBXSourcesBuildPhase section */",
				"\t\t504EC3001FED79650016851F /* Sources */ = {",
				"\t\t\tisa = PBXSourcesBuildPhase;",
				"\t\t\tbuildActionMask = 2147483647;",
				"\t\t\tfiles = (",
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
				"\t\t\t);",
				"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
				"\t\t};",
				"/* End PBXSourcesBuildPhase section */",
				"\t};",
				"}",
				"",
			].join("\n"),
			"utf8",
		);

		// Stage with voiceEnabled: true
		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});

		// Root capacitor.config.json does NOT rely on packageClassList
		const capCfgWithVoice = JSON.parse(
			readFileSync(join(iosStageDir, "capacitor.config.json"), "utf8"),
		);
		expect(capCfgWithVoice.packageClassList).toBeUndefined();

		// Simulate Capacitor 6 `cap copy` / `cap sync` wiping ios/App/App/capacitor.config.json packageClassList
		writeFileSync(
			iosCapConfigPath,
			JSON.stringify({ packageClassList: [] }, null, 2),
			"utf8",
		);

		// Registration survives cap copy/sync via NaiaBridgeViewController.swift + Main.storyboard + project.pbxproj
		expect(existsSync(bridgeVcPath)).toBe(true);
		const bridgeVcWithVoice = readFileSync(bridgeVcPath, "utf8");
		expect(bridgeVcWithVoice).toContain(
			"class NaiaBridgeViewController: CAPBridgeViewController",
		);
		expect(bridgeVcWithVoice).toContain("override open func capacitorDidLoad()");
		expect(bridgeVcWithVoice).toContain(
			"bridge?.registerPluginInstance(NaiaLanBridgePlugin())",
		);
		expect(bridgeVcWithVoice).toContain(
			"bridge?.registerPluginInstance(NaiaVoiceAudioPlugin())",
		);

		const storyboardPatched = readFileSync(storyboardPath, "utf8");
		expect(storyboardPatched).toContain(
			'customClass="NaiaBridgeViewController" customModule="App" customModuleProvider="target"',
		);
		expect(storyboardPatched).not.toContain('customClass="CAPBridgeViewController"');
		expect(storyboardPatched).not.toContain('customModule="Capacitor"');

		expect(
			readFileSync(join(iosStageDir, IOS_LAN_PLUGIN_DEST_REL), "utf8"),
		).toContain("CAPBridgedPlugin");

		const pbxWithVoice = readFileSync(pbxprojPath, "utf8");
		expect(pbxWithVoice).toContain("path = NaiaBridgeViewController.swift;");
		expect(pbxWithVoice).toContain(
			"/* NaiaBridgeViewController.swift in Sources */",
		);
		expect(pbxWithVoice).toContain("path = Plugins/NaiaLanBridgePlugin.swift;");
		expect(pbxWithVoice).toContain(
			"/* NaiaLanBridgePlugin.swift in Sources */",
		);
		expect(pbxWithVoice).toContain(
			"path = Plugins/NaiaVoiceAudioPlugin.swift;",
		);
		expect(pbxWithVoice).toContain(
			"/* NaiaVoiceAudioPlugin.swift in Sources */",
		);
		// Verify App PBXGroup children and PBXSourcesBuildPhase contain BridgeVC + LAN + Voice
		expect(pbxWithVoice).toMatch(
			/\/\* App \*\/[\s\S]*children = \([\s\S]*NaiaBridgeViewController\.swift[\s\S]*NaiaLanBridgePlugin\.swift[\s\S]*NaiaVoiceAudioPlugin\.swift[\s\S]*\);/,
		);
		expect(pbxWithVoice).toMatch(
			/isa = PBXSourcesBuildPhase;[\s\S]*files = \([\s\S]*NaiaBridgeViewController\.swift in Sources[\s\S]*NaiaLanBridgePlugin\.swift in Sources[\s\S]*NaiaVoiceAudioPlugin\.swift in Sources[\s\S]*\);/,
		);

		// Re-stage with voiceEnabled: true -> idempotent across storyboard, bridge VC, and pbxproj
		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: true,
		});
		expect(readFileSync(storyboardPath, "utf8")).toBe(storyboardPatched);
		expect(readFileSync(bridgeVcPath, "utf8")).toBe(bridgeVcWithVoice);
		expect(readFileSync(pbxprojPath, "utf8")).toBe(pbxWithVoice);

		// Re-stage with voiceEnabled: false -> keeps BridgeVC + LAN, drops Voice cleanly
		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "io.naia.team",
			appName: "Naia Team",
			voiceEnabled: false,
		});
		const capCfgNoVoice = JSON.parse(
			readFileSync(join(iosStageDir, "capacitor.config.json"), "utf8"),
		);
		expect(capCfgNoVoice.packageClassList).toBeUndefined();

		const bridgeVcNoVoice = readFileSync(bridgeVcPath, "utf8");
		expect(bridgeVcNoVoice).toContain(
			"bridge?.registerPluginInstance(NaiaLanBridgePlugin())",
		);
		expect(bridgeVcNoVoice).not.toContain("NaiaVoiceAudioPlugin");

		const pbxNoVoice = readFileSync(pbxprojPath, "utf8");
		expect(pbxNoVoice).toContain("path = NaiaBridgeViewController.swift;");
		expect(pbxNoVoice).toContain(
			"/* NaiaBridgeViewController.swift in Sources */",
		);
		expect(pbxNoVoice).toContain("path = Plugins/NaiaLanBridgePlugin.swift;");
		expect(pbxNoVoice).toContain("/* NaiaLanBridgePlugin.swift in Sources */");
		expect(pbxNoVoice).not.toContain("NaiaVoiceAudioPlugin.swift");
	});

	it("stages & registers NaiaExtBridgePlugin (Android Java + NaiaExtShareFileProvider + naia_ext_file_paths.xml & iOS Swift + pbxproj)", async () => {
		const {
			ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
			ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL,
			ANDROID_EXT_FILE_PATHS_XML_REL,
			ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
			ANDROID_EXT_SHARE_PROVIDER_SRC_REL,
			ANDROID_FILE_PATHS_XML_REL,
			IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL,
			IOS_EXT_BRIDGE_PLUGIN_DEST_REL,
			IOS_EXT_BRIDGE_PLUGIN_SRC_REL,
			patchAndroidFilePathsXml,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		expect(ANDROID_FILE_PATHS_XML_REL).toBe(ANDROID_EXT_FILE_PATHS_XML_REL);

		// 1. Android staging: MainActivity + naia_ext_file_paths.xml + NaiaExtBridgePlugin.java + NaiaExtShareFileProvider.java
		const androidStageDir = createTempDir("naia-stage-ext-android-");
		const javaMainPath = join(
			androidStageDir,
			"android/app/src/main/java/land/naia/app/MainActivity.java",
		);
		const filePathsPath = join(androidStageDir, ANDROID_EXT_FILE_PATHS_XML_REL);
		mkdirSync(
			join(androidStageDir, "android/app/src/main/java/land/naia/app"),
			{ recursive: true },
		);
		mkdirSync(join(androidStageDir, "android/app/src/main/res/xml"), {
			recursive: true,
		});
		writeFileSync(
			javaMainPath,
			[
				"package land.naia.app;",
				"",
				"import com.getcapacitor.BridgeActivity;",
				"",
				"public class MainActivity extends BridgeActivity {}",
				"",
			].join("\n"),
			"utf8",
		);
		writeFileSync(
			filePathsPath,
			[
				'<?xml version="1.0" encoding="utf-8"?>',
				'<paths xmlns:android="http://schemas.android.com/apk/res/android">',
				'    <external-path name="my_images" path="." />',
				"</paths>",
				"",
			].join("\n"),
			"utf8",
		);

		const androidResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});

		expect(androidResult.applied).toBe(true);
		expect(androidResult.plan.extBridgePlugin).toEqual({
			name: "NaiaExtBridge",
			platform: "android",
			sourceRelativePath: ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL,
			destRelativePath: ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
		});
		expect(androidResult.plan.extShareFileProvider).toEqual({
			name: "NaiaExtShareFileProvider",
			platform: "android",
			sourceRelativePath: ANDROID_EXT_SHARE_PROVIDER_SRC_REL,
			destRelativePath: ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
		});

		const stagedJavaPath = join(
			androidStageDir,
			ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
		);
		expect(existsSync(stagedJavaPath)).toBe(true);
		const javaSrc = readFileSync(stagedJavaPath, "utf8");
		expect(javaSrc).toContain("package land.naia.capacitor.ext;");
		expect(javaSrc).toContain('@CapacitorPlugin(name = "NaiaExtBridge")');
		expect(javaSrc).toContain("public class NaiaExtBridgePlugin extends Plugin");

		const stagedProviderPath = join(
			androidStageDir,
			ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
		);
		expect(existsSync(stagedProviderPath)).toBe(true);
		const providerSrc = readFileSync(stagedProviderPath, "utf8");
		expect(providerSrc).toContain("package land.naia.capacitor.ext;");
		expect(providerSrc).toContain(
			"public class NaiaExtShareFileProvider extends FileProvider",
		);

		const mainActivityPatched = readFileSync(javaMainPath, "utf8");
		expect(mainActivityPatched).toContain(
			"import land.naia.capacitor.ext.NaiaExtBridgePlugin;",
		);
		expect(mainActivityPatched).toContain(
			"registerPlugin(NaiaExtBridgePlugin.class);",
		);
		expect(
			mainActivityPatched.indexOf("registerPlugin(NaiaExtBridgePlugin.class);"),
		).toBeLessThan(
			mainActivityPatched.indexOf("super.onCreate(savedInstanceState);"),
		);

		const patchedFilePaths1 = readFileSync(filePathsPath, "utf8");
		expect(patchedFilePaths1).toContain(
			'<cache-path name="naia_ext_share" path="ext-share/" />',
		);
		// Idempotency check
		expect(patchAndroidFilePathsXml(patchedFilePaths1)).toBe(patchedFilePaths1);

		// 2. iOS staging: NaiaExtBridgePlugin.swift + NaiaBridgeViewController.swift + pbxproj
		const iosStageDir = createTempDir("naia-stage-ext-ios-");
		const pbxprojPath = join(
			iosStageDir,
			"ios/App/App.xcodeproj/project.pbxproj",
		);
		mkdirSync(join(iosStageDir, "ios/App/App.xcodeproj"), { recursive: true });
		writeFileSync(
			pbxprojPath,
			[
				"// !$*UTF8*$!",
				"{",
				"\tobjects = {",
				"/* Begin PBXBuildFile section */",
				"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
				"/* End PBXBuildFile section */",
				"/* Begin PBXFileReference section */",
				'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
				"/* End PBXFileReference section */",
				"/* Begin PBXGroup section */",
				"\t\t504EC3061FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXGroup;",
				"\t\t\tchildren = (",
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
				"\t\t\t);",
				"\t\t\tpath = App;",
				'\t\t\tsourceTree = "<group>";',
				"\t\t};",
				"/* End PBXGroup section */",
				"/* Begin PBXSourcesBuildPhase section */",
				"\t\t504EC3001FED79650016851F /* Sources */ = {",
				"\t\t\tisa = PBXSourcesBuildPhase;",
				"\t\t\tbuildActionMask = 2147483647;",
				"\t\t\tfiles = (",
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
				"\t\t\t);",
				"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
				"\t\t};",
				"/* End PBXSourcesBuildPhase section */",
				"\t};",
				"}",
				"",
			].join("\n"),
			"utf8",
		);

		const iosResult = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: false,
		});

		expect(iosResult.applied).toBe(true);
		expect(iosResult.plan.extBridgePlugin).toEqual({
			name: "NaiaExtBridge",
			platform: "ios",
			sourceRelativePath: IOS_EXT_BRIDGE_PLUGIN_SRC_REL,
			destRelativePath: IOS_EXT_BRIDGE_PLUGIN_DEST_REL,
		});
		expect(iosResult.plan.extShareFileProvider).toBeNull();

		const stagedSwiftPath = join(iosStageDir, IOS_EXT_BRIDGE_PLUGIN_DEST_REL);
		expect(existsSync(stagedSwiftPath)).toBe(true);
		const swiftSrc = readFileSync(stagedSwiftPath, "utf8");
		expect(swiftSrc).toContain('public let identifier = "NaiaExtBridgePlugin"');
		expect(swiftSrc).toContain('public let jsName = "NaiaExtBridge"');
		expect(swiftSrc).toContain("CAPBridgedPlugin");

		const bridgeVcSrc = readFileSync(
			join(iosStageDir, IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL),
			"utf8",
		);
		expect(bridgeVcSrc).toContain(
			"bridge?.registerPluginInstance(NaiaExtBridgePlugin())",
		);

		const pbxSrc = readFileSync(pbxprojPath, "utf8");
		expect(pbxSrc).toContain("A1A100040000000000000001");
		expect(pbxSrc).toContain("A1A100040000000000000002");
		expect(pbxSrc).toContain("path = Plugins/NaiaExtBridgePlugin.swift;");
		expect(pbxSrc).toContain("/* NaiaExtBridgePlugin.swift in Sources */");
	});

	it("stages dedicated NaiaExtShareFileProvider & res/xml/naia_ext_file_paths.xml when absent, preserves pre-existing unrelated FileProvider, and is idempotent", async () => {
		const {
			ANDROID_EXT_FILE_PATHS_XML_REL,
			ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
			patchAndroidFilePathsXml,
			patchAndroidManifestFileProvider,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();

		// Case 1: Minimal AndroidManifest.xml with NO FileProvider and NO res/xml/
		const minimalStageDir = createTempDir("naia-stage-android-no-filepaths-");
		const minimalManifestPath = join(
			minimalStageDir,
			"android/app/src/main/AndroidManifest.xml",
		);
		const minimalFilePathsPath = join(
			minimalStageDir,
			ANDROID_EXT_FILE_PATHS_XML_REL,
		);
		const minimalProviderPath = join(
			minimalStageDir,
			ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
		);

		mkdirSync(join(minimalStageDir, "android/app/src/main"), {
			recursive: true,
		});
		writeFileSync(
			minimalManifestPath,
			[
				'<?xml version="1.0" encoding="utf-8"?>',
				'<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
				"    <application>",
				'        <activity android:name=".MainActivity">',
				"        </activity>",
				"    </application>",
				"</manifest>",
				"",
			].join("\n"),
			"utf8",
		);
		expect(existsSync(minimalFilePathsPath)).toBe(false);

		const minimalResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: minimalStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		expect(minimalResult.applied).toBe(true);
		expect(existsSync(minimalProviderPath)).toBe(true);
		expect(existsSync(minimalFilePathsPath)).toBe(true);

		const createdFilePaths = readFileSync(minimalFilePathsPath, "utf8");
		expect(createdFilePaths).toContain('<?xml version="1.0" encoding="utf-8"?>');
		expect(createdFilePaths).toContain(
			'<paths xmlns:android="http://schemas.android.com/apk/res/android">',
		);
		expect(createdFilePaths).toContain(
			'<cache-path name="naia_ext_share" path="ext-share/" />',
		);
		expect(patchAndroidFilePathsXml(createdFilePaths)).toBe(createdFilePaths);

		const patchedMinimalManifest = readFileSync(minimalManifestPath, "utf8");
		expect(patchedMinimalManifest).toContain(
			'android:name="land.naia.capacitor.ext.NaiaExtShareFileProvider"',
		);
		expect(patchedMinimalManifest).toContain(
			'android:authorities="${applicationId}.naia.ext.fileprovider"',
		);
		expect(patchedMinimalManifest).toContain(
			'android:resource="@xml/naia_ext_file_paths"',
		);

		// Case 2: AndroidManifest.xml that ALREADY contains an unrelated FileProvider (${applicationId}.other + @xml/other_paths)
		const collisionStageDir = createTempDir("naia-stage-android-other-fp-");
		const collisionManifestPath = join(
			collisionStageDir,
			"android/app/src/main/AndroidManifest.xml",
		);
		const collisionFilePathsPath = join(
			collisionStageDir,
			ANDROID_EXT_FILE_PATHS_XML_REL,
		);
		const collisionProviderPath = join(
			collisionStageDir,
			ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
		);

		mkdirSync(join(collisionStageDir, "android/app/src/main"), {
			recursive: true,
		});
		const otherProviderSnippet = [
			"        <provider",
			'            android:name="androidx.core.content.FileProvider"',
			'            android:authorities="${applicationId}.other"',
			'            android:exported="false"',
			'            android:grantUriPermissions="true">',
			"            <meta-data",
			'                android:name="android.support.FILE_PROVIDER_PATHS"',
			'                android:resource="@xml/other_paths" />',
			"        </provider>",
		].join("\n");
		writeFileSync(
			collisionManifestPath,
			[
				'<?xml version="1.0" encoding="utf-8"?>',
				'<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
				"    <application>",
				'        <activity android:name=".MainActivity">',
				"        </activity>",
				otherProviderSnippet,
				"    </application>",
				"</manifest>",
				"",
			].join("\n"),
			"utf8",
		);

		const collisionResult = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: collisionStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		expect(collisionResult.applied).toBe(true);
		expect(existsSync(collisionProviderPath)).toBe(true);
		expect(existsSync(collisionFilePathsPath)).toBe(true);

		const patchedCollisionManifest = readFileSync(
			collisionManifestPath,
			"utf8",
		);
		// Preserves existing unrelated provider completely untouched
		expect(patchedCollisionManifest).toContain(otherProviderSnippet);
		// AND still injects dedicated NaiaExtShareFileProvider
		expect(patchedCollisionManifest).toContain(
			'android:name="land.naia.capacitor.ext.NaiaExtShareFileProvider"',
		);
		expect(patchedCollisionManifest).toContain(
			'android:authorities="${applicationId}.naia.ext.fileprovider"',
		);
		expect(patchedCollisionManifest).toContain(
			'android:resource="@xml/naia_ext_file_paths"',
		);

		// Case 3: Idempotency — re-running patchAndroidManifestFileProvider & re-staging yields exactly 1 NaiaExtShareFileProvider block
		expect(patchAndroidManifestFileProvider(patchedCollisionManifest)).toBe(
			patchedCollisionManifest,
		);
		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: collisionStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		const restagedCollisionManifest = readFileSync(
			collisionManifestPath,
			"utf8",
		);
		expect(
			restagedCollisionManifest.match(
				/land\.naia\.capacitor\.ext\.NaiaExtShareFileProvider/g,
			)?.length,
		).toBe(1);
		expect(
			restagedCollisionManifest.match(/\$\{applicationId\}\.other/g)?.length,
		).toBe(1);
		expect(readFileSync(collisionFilePathsPath, "utf8")).toBe(createdFilePaths);
	});

	it("stages Android NaiaExtBridgeDraftStoreTest.java and patches android/app/build.gradle with org.json:json idempotently", async () => {
		const {
			ANDROID_EXT_BRIDGE_TEST_DEST_REL,
			ANDROID_EXT_BRIDGE_TEST_SRC_REL,
			patchAndroidAppBuildGradle,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const androidStageDir = createTempDir("naia-stage-android-test-gradle-");
		const buildGradlePath = join(androidStageDir, "android/app/build.gradle");

		mkdirSync(join(androidStageDir, "android/app"), { recursive: true });
		writeFileSync(
			buildGradlePath,
			[
				"apply plugin: 'com.android.application'",
				"",
				"dependencies {",
				'    implementation "androidx.appcompat:appcompat:$androidxAppCompatVersion"',
				'    testImplementation "junit:junit:$junitVersion"',
				"}",
				"",
			].join("\n"),
			"utf8",
		);

		const result = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});

		expect(result.applied).toBe(true);
		expect(result.plan.extBridgeNativeTest).toEqual({
			name: "NaiaExtBridgeDraftStoreTest",
			platform: "android",
			sourceRelativePath: ANDROID_EXT_BRIDGE_TEST_SRC_REL,
			destRelativePath: ANDROID_EXT_BRIDGE_TEST_DEST_REL,
		});

		const stagedTestPath = join(
			androidStageDir,
			ANDROID_EXT_BRIDGE_TEST_DEST_REL,
		);
		expect(existsSync(stagedTestPath)).toBe(true);
		const testSrc = readFileSync(stagedTestPath, "utf8");
		expect(testSrc).toContain("package land.naia.capacitor.ext;");
		expect(testSrc).toContain("public class NaiaExtBridgeDraftStoreTest");

		const patchedGradle1 = readFileSync(buildGradlePath, "utf8");
		expect(patchedGradle1).toContain(
			"testImplementation 'org.json:json:20240303'",
		);
		expect(patchAndroidAppBuildGradle(patchedGradle1)).toBe(patchedGradle1);

		// Re-stage -> idempotent (single org.json:json entry)
		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		const patchedGradle2 = readFileSync(buildGradlePath, "utf8");
		expect(patchedGradle2).toBe(patchedGradle1);
		expect(patchedGradle2.match(/org\.json:json/g)?.length).toBe(1);
	});

	it("stages iOS NaiaExtBridgePluginTests.swift, wires it into AppTests in project.pbxproj when present, and never adds it to the App target when absent", async () => {
		const {
			IOS_EXT_BRIDGE_TEST_DEST_REL,
			IOS_EXT_BRIDGE_TEST_SRC_REL,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();

		// Case 1: project.pbxproj WITHOUT AppTests target/group -> must NOT add test file to App target
		const iosNoTestsStageDir = createTempDir("naia-stage-ios-no-apptests-");
		const noTestsPbxPath = join(
			iosNoTestsStageDir,
			"ios/App/App.xcodeproj/project.pbxproj",
		);
		mkdirSync(join(iosNoTestsStageDir, "ios/App/App.xcodeproj"), {
			recursive: true,
		});
		writeFileSync(
			noTestsPbxPath,
			[
				"// !$*UTF8*$!",
				"{",
				"\tobjects = {",
				"/* Begin PBXBuildFile section */",
				"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
				"/* End PBXBuildFile section */",
				"/* Begin PBXFileReference section */",
				'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
				"/* End PBXFileReference section */",
				"/* Begin PBXGroup section */",
				"\t\t504EC3061FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXGroup;",
				"\t\t\tchildren = (",
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
				"\t\t\t);",
				"\t\t\tpath = App;",
				'\t\t\tsourceTree = "<group>";',
				"\t\t};",
				"/* End PBXGroup section */",
				"/* Begin PBXNativeTarget section */",
				"\t\t504EC3031FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXNativeTarget;",
				"\t\t\tbuildPhases = (",
				"\t\t\t\t504EC3001FED79650016851F /* Sources */,",
				"\t\t\t);",
				"\t\t\tname = App;",
				"\t\t};",
				"/* End PBXNativeTarget section */",
				"/* Begin PBXSourcesBuildPhase section */",
				"\t\t504EC3001FED79650016851F /* Sources */ = {",
				"\t\t\tisa = PBXSourcesBuildPhase;",
				"\t\t\tbuildActionMask = 2147483647;",
				"\t\t\tfiles = (",
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
				"\t\t\t);",
				"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
				"\t\t};",
				"/* End PBXSourcesBuildPhase section */",
				"\t};",
				"}",
				"",
			].join("\n"),
			"utf8",
		);

		const noTestsResult = stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosNoTestsStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: false,
		});

		expect(noTestsResult.applied).toBe(true);
		expect(noTestsResult.plan.extBridgeNativeTest).toEqual({
			name: "NaiaExtBridgePluginTests",
			platform: "ios",
			sourceRelativePath: IOS_EXT_BRIDGE_TEST_SRC_REL,
			destRelativePath: IOS_EXT_BRIDGE_TEST_DEST_REL,
		});
		const stagedTestNoTargetPath = join(
			iosNoTestsStageDir,
			IOS_EXT_BRIDGE_TEST_DEST_REL,
		);
		expect(existsSync(stagedTestNoTargetPath)).toBe(true);
		expect(readFileSync(stagedTestNoTargetPath, "utf8")).toContain(
			"final class NaiaExtBridgePluginTests: XCTestCase",
		);

		const pbxWithoutAppTests = readFileSync(noTestsPbxPath, "utf8");
		expect(pbxWithoutAppTests).not.toContain("NaiaExtBridgePluginTests.swift");
		expect(pbxWithoutAppTests).not.toContain("A1A100050000000000000001");
		expect(pbxWithoutAppTests).not.toContain("A1A100050000000000000002");

		// Case 2: project.pbxproj WITH AppTests group & target -> wires ONLY into AppTests, NEVER into App
		const iosWithTestsStageDir = createTempDir("naia-stage-ios-with-apptests-");
		const withTestsPbxPath = join(
			iosWithTestsStageDir,
			"ios/App/App.xcodeproj/project.pbxproj",
		);
		mkdirSync(join(iosWithTestsStageDir, "ios/App/App.xcodeproj"), {
			recursive: true,
		});
		writeFileSync(
			withTestsPbxPath,
			[
				"// !$*UTF8*$!",
				"{",
				"\tobjects = {",
				"/* Begin PBXBuildFile section */",
				"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
				"\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = 604EC3071FED79650016851F /* AppTests.swift */; };",
				"/* End PBXBuildFile section */",
				"/* Begin PBXFileReference section */",
				'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
				'\t\t604EC3071FED79650016851F /* AppTests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppTests.swift; sourceTree = "<group>"; };',
				"/* End PBXFileReference section */",
				"/* Begin PBXGroup section */",
				"\t\t504EC3061FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXGroup;",
				"\t\t\tchildren = (",
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
				"\t\t\t);",
				"\t\t\tpath = App;",
				'\t\t\tsourceTree = "<group>";',
				"\t\t};",
				"\t\t604EC3061FED79650016851F /* AppTests */ = {",
				"\t\t\tisa = PBXGroup;",
				"\t\t\tchildren = (",
				"\t\t\t\t604EC3071FED79650016851F /* AppTests.swift */,",
				"\t\t\t);",
				"\t\t\tpath = AppTests;",
				'\t\t\tsourceTree = "<group>";',
				"\t\t};",
				"/* End PBXGroup section */",
				"/* Begin PBXNativeTarget section */",
				"\t\t504EC3031FED79650016851F /* App */ = {",
				"\t\t\tisa = PBXNativeTarget;",
				"\t\t\tbuildPhases = (",
				"\t\t\t\t504EC3001FED79650016851F /* Sources */,",
				"\t\t\t);",
				"\t\t\tname = App;",
				"\t\t};",
				"\t\t604EC3031FED79650016851F /* AppTests */ = {",
				"\t\t\tisa = PBXNativeTarget;",
				"\t\t\tbuildPhases = (",
				"\t\t\t\t604EC3001FED79650016851F /* Sources */,",
				"\t\t\t);",
				"\t\t\tname = AppTests;",
				"\t\t};",
				"/* End PBXNativeTarget section */",
				"/* Begin PBXSourcesBuildPhase section */",
				"\t\t504EC3001FED79650016851F /* Sources */ = {",
				"\t\t\tisa = PBXSourcesBuildPhase;",
				"\t\t\tbuildActionMask = 2147483647;",
				"\t\t\tfiles = (",
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
				"\t\t\t);",
				"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
				"\t\t};",
				"\t\t604EC3001FED79650016851F /* Sources */ = {",
				"\t\t\tisa = PBXSourcesBuildPhase;",
				"\t\t\tbuildActionMask = 2147483647;",
				"\t\t\tfiles = (",
				"\t\t\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */,",
				"\t\t\t);",
				"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
				"\t\t};",
				"/* End PBXSourcesBuildPhase section */",
				"\t};",
				"}",
				"",
			].join("\n"),
			"utf8",
		);

		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosWithTestsStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: false,
		});

		const pbxWithAppTests1 = readFileSync(withTestsPbxPath, "utf8");
		expect(pbxWithAppTests1).toContain("A1A100050000000000000001");
		expect(pbxWithAppTests1).toContain("A1A100050000000000000002");
		expect(pbxWithAppTests1).toContain("path = NaiaExtBridgePluginTests.swift;");
		expect(pbxWithAppTests1).toContain(
			"/* NaiaExtBridgePluginTests.swift in Sources */",
		);
		// Must be in AppTests PBXGroup and AppTests PBXSourcesBuildPhase (604EC300...)
		expect(pbxWithAppTests1).toMatch(
			/\/\* AppTests \*\/\s*=\s*\{\s*isa = PBXGroup;\s*children = \([\s\S]*?A1A100050000000000000001 \/\* NaiaExtBridgePluginTests\.swift \*\/,[\s\S]*?\);/,
		);
		expect(pbxWithAppTests1).toMatch(
			/604EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?files = \([\s\S]*?A1A100050000000000000002 \/\* NaiaExtBridgePluginTests\.swift in Sources \*\/,[\s\S]*?\);/,
		);
		// Must NOT be in main App PBXGroup or main App PBXSourcesBuildPhase (504EC300...)
		const appSourcesPhase = pbxWithAppTests1.match(
			/504EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?\};/,
		)?.[0];
		expect(appSourcesPhase).toBeTruthy();
		expect(appSourcesPhase).not.toContain("NaiaExtBridgePluginTests.swift");
		expect(appSourcesPhase).not.toContain("A1A100050000000000000002");

		// Re-stage -> idempotent
		stageCapacitorApp({
			platform: "ios",
			distDir,
			stageDir: iosWithTestsStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
			voiceEnabled: false,
		});
		expect(readFileSync(withTestsPbxPath, "utf8")).toBe(pbxWithAppTests1);
	});

	it("reuses pre-existing custom PBXFileReference and PBXBuildFile IDs in AppTests without creating dangling references", async () => {
		const { patchIosXcodePbxproj } = await loadStageModule();

		const assertZeroDanglingIds = (pbx: string) => {
			const fileRefSection = pbx.match(
				/\/\* Begin PBXFileReference section \*\/([\s\S]*?)\/\* End PBXFileReference section \*\//,
			)?.[1];
			const buildFileSection = pbx.match(
				/\/\* Begin PBXBuildFile section \*\/([\s\S]*?)\/\* End PBXBuildFile section \*\//,
			)?.[1];
			const groupSection = pbx.match(
				/\/\* Begin PBXGroup section \*\/([\s\S]*?)\/\* End PBXGroup section \*\//,
			)?.[1];
			const sourcesSection = pbx.match(
				/\/\* Begin PBXSourcesBuildPhase section \*\/([\s\S]*?)\/\* End PBXSourcesBuildPhase section \*\//,
			)?.[1];

			expect(fileRefSection).toBeTruthy();
			expect(buildFileSection).toBeTruthy();
			expect(groupSection).toBeTruthy();
			expect(sourcesSection).toBeTruthy();

			const definedFileRefIds = new Set(
				[...(fileRefSection ?? "").matchAll(/^[ \t]*([A-Fa-f0-9]{16,32})\b/gm)].map(
					(m) => m[1],
				),
			);
			const definedBuildFileIds = new Set(
				[...(buildFileSection ?? "").matchAll(/^[ \t]*([A-Fa-f0-9]{16,32})\b/gm)].map(
					(m) => m[1],
				),
			);

			for (const match of (buildFileSection ?? "").matchAll(
				/\bfileRef\s*=\s*([A-Fa-f0-9]{16,32})\b/g,
			)) {
				expect(definedFileRefIds.has(match[1])).toBe(true);
			}
			for (const groupMatch of (groupSection ?? "").matchAll(
				/children = \(([\s\S]*?)\);/g,
			)) {
				for (const childMatch of groupMatch[1].matchAll(
					/^[ \t]*([A-Fa-f0-9]{16,32})\b/gm,
				)) {
					expect(definedFileRefIds.has(childMatch[1])).toBe(true);
				}
			}
			for (const phaseMatch of (sourcesSection ?? "").matchAll(
				/files = \(([\s\S]*?)\);/g,
			)) {
				for (const fileMatch of phaseMatch[1].matchAll(
					/^[ \t]*([A-Fa-f0-9]{16,32})\b/gm,
				)) {
					expect(definedBuildFileIds.has(fileMatch[1])).toBe(true);
				}
			}
		};

		// Case A: pre-existing custom PBXFileReference ID in AppTests group, with NO PBXBuildFile and NO AppTests Sources entry
		const pbxCaseA = [
			"// !$*UTF8*$!",
			"{",
			"\tobjects = {",
			"/* Begin PBXBuildFile section */",
			"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
			"\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = 604EC3071FED79650016851F /* AppTests.swift */; };",
			"/* End PBXBuildFile section */",
			"/* Begin PBXFileReference section */",
			'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
			'\t\t604EC3071FED79650016851F /* AppTests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppTests.swift; sourceTree = "<group>"; };',
			'\t\tDEADBEEF0000000000000001 /* NaiaExtBridgePluginTests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = NaiaExtBridgePluginTests.swift; sourceTree = "<group>"; };',
			"/* End PBXFileReference section */",
			"/* Begin PBXGroup section */",
			"\t\t504EC3061FED79650016851F /* App */ = {",
			"\t\t\tisa = PBXGroup;",
			"\t\t\tchildren = (",
			"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
			"\t\t\t);",
			"\t\t\tpath = App;",
			'\t\t\tsourceTree = "<group>";',
			"\t\t};",
			"\t\t604EC3061FED79650016851F /* AppTests */ = {",
			"\t\t\tisa = PBXGroup;",
			"\t\t\tchildren = (",
			"\t\t\t\t604EC3071FED79650016851F /* AppTests.swift */,",
			"\t\t\t\tDEADBEEF0000000000000001 /* NaiaExtBridgePluginTests.swift */,",
			"\t\t\t);",
			"\t\t\tpath = AppTests;",
			'\t\t\tsourceTree = "<group>";',
			"\t\t};",
			"/* End PBXGroup section */",
			"/* Begin PBXNativeTarget section */",
			"\t\t504EC3031FED79650016851F /* App */ = {",
			"\t\t\tisa = PBXNativeTarget;",
			"\t\t\tbuildPhases = (",
			"\t\t\t\t504EC3001FED79650016851F /* Sources */,",
			"\t\t\t);",
			"\t\t\tname = App;",
			"\t\t};",
			"\t\t604EC3031FED79650016851F /* AppTests */ = {",
			"\t\t\tisa = PBXNativeTarget;",
			"\t\t\tbuildPhases = (",
			"\t\t\t\t604EC3001FED79650016851F /* Sources */,",
			"\t\t\t);",
			"\t\t\tname = AppTests;",
			"\t\t};",
			"/* End PBXNativeTarget section */",
			"/* Begin PBXSourcesBuildPhase section */",
			"\t\t504EC3001FED79650016851F /* Sources */ = {",
			"\t\t\tisa = PBXSourcesBuildPhase;",
			"\t\t\tbuildActionMask = 2147483647;",
			"\t\t\tfiles = (",
			"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
			"\t\t\t);",
			"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
			"\t\t};",
			"\t\t604EC3001FED79650016851F /* Sources */ = {",
			"\t\t\tisa = PBXSourcesBuildPhase;",
			"\t\t\tbuildActionMask = 2147483647;",
			"\t\t\tfiles = (",
			"\t\t\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */,",
			"\t\t\t);",
			"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
			"\t\t};",
			"/* End PBXSourcesBuildPhase section */",
			"\t};",
			"}",
			"",
		].join("\n");

		const patchedA = patchIosXcodePbxproj(pbxCaseA);
		expect(patchedA).not.toContain("A1A100050000000000000001");
		expect(
			patchedA.match(
				/isa = PBXFileReference;[^\r\n]*NaiaExtBridgePluginTests\.swift/g,
			)?.length,
		).toBe(1);
		expect(patchedA).toContain(
			"A1A100050000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = DEADBEEF0000000000000001 /* NaiaExtBridgePluginTests.swift */; };",
		);
		expect(patchedA).toMatch(
			/604EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?files = \([\s\S]*?A1A100050000000000000002 \/\* NaiaExtBridgePluginTests\.swift in Sources \*\/,[\s\S]*?\);/,
		);
		const appSourcesA = patchedA.match(
			/504EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?\};/,
		)?.[0];
		expect(appSourcesA).toBeTruthy();
		expect(appSourcesA).not.toContain("NaiaExtBridgePluginTests.swift");
		expect(appSourcesA).not.toContain("A1A100050000000000000002");
		assertZeroDanglingIds(patchedA);
		expect(patchIosXcodePbxproj(patchedA)).toBe(patchedA);

		// Case B: pre-existing custom PBXFileReference ID AND custom PBXBuildFile ID, missing from AppTests Sources phase
		const pbxCaseB = pbxCaseA.replace(
			"/* End PBXBuildFile section */",
			"\t\tDEADBEEF0000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = DEADBEEF0000000000000001 /* NaiaExtBridgePluginTests.swift */; };\n/* End PBXBuildFile section */",
		);

		const patchedB = patchIosXcodePbxproj(pbxCaseB);
		expect(patchedB).not.toContain("A1A100050000000000000001");
		expect(patchedB).not.toContain("A1A100050000000000000002");
		expect(
			patchedB.match(
				/isa = PBXFileReference;[^\r\n]*NaiaExtBridgePluginTests\.swift/g,
			)?.length,
		).toBe(1);
		expect(
			patchedB.match(
				/isa = PBXBuildFile;[^\r\n]*NaiaExtBridgePluginTests\.swift/g,
			)?.length,
		).toBe(1);
		expect(patchedB).toMatch(
			/604EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?files = \([\s\S]*?DEADBEEF0000000000000002 \/\* NaiaExtBridgePluginTests\.swift in Sources \*\/,[\s\S]*?\);/,
		);
		const appSourcesB = patchedB.match(
			/504EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?\};/,
		)?.[0];
		expect(appSourcesB).toBeTruthy();
		expect(appSourcesB).not.toContain("NaiaExtBridgePluginTests.swift");
		expect(appSourcesB).not.toContain("DEADBEEF0000000000000002");
		assertZeroDanglingIds(patchedB);
		expect(patchIosXcodePbxproj(patchedB)).toBe(patchedB);

		// Case C: damaged project from previous staging version — custom PBXFileReference DEADBEEF0000000000000001
		// + existing PBXBuildFile A1A100050000000000000002 pointing to missing A1A100050000000000000001
		// + AppTests PBXSourcesBuildPhase referencing A1A100050000000000000002
		const pbxCaseC = pbxCaseA
			.replace(
				"/* End PBXBuildFile section */",
				"\t\tA1A100050000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = A1A100050000000000000001 /* NaiaExtBridgePluginTests.swift */; };\n/* End PBXBuildFile section */",
			)
			.replace(
				"\t\t\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */,",
				"\t\t\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */,\n\t\t\t\tA1A100050000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */,",
			);

		const patchedC = patchIosXcodePbxproj(pbxCaseC);
		expect(patchedC).toContain(
			"A1A100050000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = DEADBEEF0000000000000001 /* NaiaExtBridgePluginTests.swift */; };",
		);
		expect(patchedC).not.toContain("A1A100050000000000000001");
		expect(
			patchedC.match(
				/isa = PBXFileReference;[^\r\n]*NaiaExtBridgePluginTests\.swift/g,
			)?.length,
		).toBe(1);
		expect(
			patchedC.match(
				/isa = PBXBuildFile;[^\r\n]*NaiaExtBridgePluginTests\.swift/g,
			)?.length,
		).toBe(1);
		expect(patchedC).toMatch(
			/604EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?files = \([\s\S]*?A1A100050000000000000002 \/\* NaiaExtBridgePluginTests\.swift in Sources \*\/,[\s\S]*?\);/,
		);
		assertZeroDanglingIds(patchedC);
		expect(patchIosXcodePbxproj(patchedC)).toBe(patchedC);

		// Case D: self-heal main App plugin (NaiaExtBridgePlugin.swift) with custom PBXFileReference,
		// dangling PBXBuildFile.fileRef, and stale IDs in App PBXGroup + App PBXSourcesBuildPhase
		const pbxCaseD = pbxCaseA
			.replace(
				"/* End PBXFileReference section */",
				'\t\tCAFEBABE0000000000000001 /* NaiaExtBridgePlugin.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Plugins/NaiaExtBridgePlugin.swift; sourceTree = "<group>"; };\n/* End PBXFileReference section */',
			)
			.replace(
				"/* End PBXBuildFile section */",
				"\t\tA1A100040000000000000002 /* NaiaExtBridgePlugin.swift in Sources */ = {isa = PBXBuildFile; fileRef = A1A100040000000000000001 /* NaiaExtBridgePlugin.swift */; };\n/* End PBXBuildFile section */",
			)
			.replace(
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
				"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,\n\t\t\t\tA1A100040000000000000001 /* NaiaExtBridgePlugin.swift */,",
			)
			.replace(
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
				"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,\n\t\t\t\tBBBBBBBB0000000000000002 /* NaiaExtBridgePlugin.swift in Sources */,",
			);

		const patchedD = patchIosXcodePbxproj(pbxCaseD);
		expect(patchedD).toContain(
			"A1A100040000000000000002 /* NaiaExtBridgePlugin.swift in Sources */ = {isa = PBXBuildFile; fileRef = CAFEBABE0000000000000001 /* NaiaExtBridgePlugin.swift */; };",
		);
		expect(patchedD).not.toContain("A1A100040000000000000001");
		expect(patchedD).not.toContain("BBBBBBBB0000000000000002");
		expect(patchedD).toMatch(
			/\/\* App \*\/\s*=\s*\{\s*isa = PBXGroup;\s*children = \([\s\S]*?CAFEBABE0000000000000001 \/\* NaiaExtBridgePlugin\.swift \*\/,[\s\S]*?\);/,
		);
		expect(patchedD).toMatch(
			/504EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?files = \([\s\S]*?A1A100040000000000000002 \/\* NaiaExtBridgePlugin\.swift in Sources \*\/,[\s\S]*?\);/,
		);
		assertZeroDanglingIds(patchedD);
		expect(patchIosXcodePbxproj(patchedD)).toBe(patchedD);
	});

	it("scopes App plugin Sources repair and insertion strictly to App PBXSourcesBuildPhase when AppTests precedes App", async () => {
		const { patchIosXcodePbxproj } = await loadStageModule();

		const pbxAppTestsFirst = [
			"// !$*UTF8*$!",
			"{",
			"\tobjects = {",
			"/* Begin PBXBuildFile section */",
			"\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };",
			"\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */ = {isa = PBXBuildFile; fileRef = 604EC3071FED79650016851F /* AppTests.swift */; };",
			"\t\tA1A100040000000000000002 /* NaiaExtBridgePlugin.swift in Sources */ = {isa = PBXBuildFile; fileRef = CAFEBABE0000000000000001 /* NaiaExtBridgePlugin.swift */; };",
			"/* End PBXBuildFile section */",
			"/* Begin PBXFileReference section */",
			'\t\t504EC3071FED79650016851F /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };',
			'\t\t604EC3071FED79650016851F /* AppTests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppTests.swift; sourceTree = "<group>"; };',
			'\t\tCAFEBABE0000000000000001 /* NaiaExtBridgePlugin.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Plugins/NaiaExtBridgePlugin.swift; sourceTree = "<group>"; };',
			"/* End PBXFileReference section */",
			"/* Begin PBXGroup section */",
			"\t\t504EC3061FED79650016851F /* App */ = {",
			"\t\t\tisa = PBXGroup;",
			"\t\t\tchildren = (",
			"\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,",
			"\t\t\t\tCAFEBABE0000000000000001 /* NaiaExtBridgePlugin.swift */,",
			"\t\t\t);",
			"\t\t\tpath = App;",
			'\t\t\tsourceTree = "<group>";',
			"\t\t};",
			"\t\t604EC3061FED79650016851F /* AppTests */ = {",
			"\t\t\tisa = PBXGroup;",
			"\t\t\tchildren = (",
			"\t\t\t\t604EC3071FED79650016851F /* AppTests.swift */,",
			"\t\t\t);",
			"\t\t\tpath = AppTests;",
			'\t\t\tsourceTree = "<group>";',
			"\t\t};",
			"/* End PBXGroup section */",
			"/* Begin PBXNativeTarget section */",
			"\t\t604EC3031FED79650016851F /* AppTests */ = {",
			"\t\t\tisa = PBXNativeTarget;",
			"\t\t\tbuildPhases = (",
			"\t\t\t\t604EC3001FED79650016851F /* Sources */,",
			"\t\t\t);",
			"\t\t\tname = AppTests;",
			"\t\t};",
			"\t\t504EC3031FED79650016851F /* App */ = {",
			"\t\t\tisa = PBXNativeTarget;",
			"\t\t\tbuildPhases = (",
			"\t\t\t\t504EC3001FED79650016851F /* Sources */,",
			"\t\t\t);",
			"\t\t\tname = App;",
			"\t\t};",
			"/* End PBXNativeTarget section */",
			"/* Begin PBXSourcesBuildPhase section */",
			"\t\t604EC3001FED79650016851F /* Sources */ = {",
			"\t\t\tisa = PBXSourcesBuildPhase;",
			"\t\t\tbuildActionMask = 2147483647;",
			"\t\t\tfiles = (",
			"\t\t\t\t604EC3081FED79650016851F /* AppTests.swift in Sources */,",
			"\t\t\t);",
			"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
			"\t\t};",
			"\t\t504EC3001FED79650016851F /* Sources */ = {",
			"\t\t\tisa = PBXSourcesBuildPhase;",
			"\t\t\tbuildActionMask = 2147483647;",
			"\t\t\tfiles = (",
			"\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,",
			"\t\t\t\tBBBBBBBB0000000000000002 /* NaiaExtBridgePlugin.swift in Sources */,",
			"\t\t\t);",
			"\t\t\trunOnlyForDeploymentPostprocessing = 0;",
			"\t\t};",
			"/* End PBXSourcesBuildPhase section */",
			"\t};",
			"}",
			"",
		].join("\n");

		const patched = patchIosXcodePbxproj(pbxAppTestsFirst);

		const appSourcesPhase = patched.match(
			/504EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?\};/,
		)?.[0];
		const appTestsSourcesPhase = patched.match(
			/604EC3001FED79650016851F \/\* Sources \*\/ = \{[\s\S]*?\};/,
		)?.[0];

		expect(appSourcesPhase).toBeTruthy();
		expect(appTestsSourcesPhase).toBeTruthy();

		// 1) App's PBXSourcesBuildPhase has repaired valid effectiveBuildFileId for NaiaExtBridgePlugin.swift,
		//    contains BridgeVC + LAN + ExtBridge, and has ZERO stale IDs or test files.
		expect(appSourcesPhase).toContain(
			"A1A100040000000000000002 /* NaiaExtBridgePlugin.swift in Sources */,",
		);
		expect(appSourcesPhase).toContain(
			"/* NaiaBridgeViewController.swift in Sources */",
		);
		expect(appSourcesPhase).toContain(
			"/* NaiaLanBridgePlugin.swift in Sources */",
		);
		expect(appSourcesPhase).not.toContain("BBBBBBBB0000000000000002");
		expect(appSourcesPhase).not.toContain("NaiaExtBridgePluginTests.swift");
		expect(patched).not.toContain("BBBBBBBB0000000000000002");

		// 2) AppTests's PBXSourcesBuildPhase contains NaiaExtBridgePluginTests.swift
		//    and does NOT contain any main App plugin sources.
		expect(appTestsSourcesPhase).toContain(
			"A1A100050000000000000002 /* NaiaExtBridgePluginTests.swift in Sources */,",
		);
		expect(appTestsSourcesPhase).not.toContain(
			"NaiaBridgeViewController.swift",
		);
		expect(appTestsSourcesPhase).not.toContain("NaiaLanBridgePlugin.swift");
		expect(appTestsSourcesPhase).not.toContain("NaiaExtBridgePlugin.swift");

		// Idempotency
		expect(patchIosXcodePbxproj(patched)).toBe(patched);
	});
});
