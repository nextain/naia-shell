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
	IOS_EXT_BRIDGE_PLUGIN_SRC_REL: string;
	IOS_EXT_BRIDGE_PLUGIN_DEST_REL: string;
	ANDROID_FILE_PATHS_XML_REL: string;
	IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL: string;
	patchAndroidManifestFileProvider: (xml: string) => string;
	patchAndroidFilePathsXml: (xml: string) => string;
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

	it("stages & registers NaiaExtBridgePlugin (Android Java + file_paths.xml & iOS Swift + pbxproj) with v1.2 security invariants", async () => {
		const {
			ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
			ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL,
			ANDROID_FILE_PATHS_XML_REL,
			IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL,
			IOS_EXT_BRIDGE_PLUGIN_DEST_REL,
			IOS_EXT_BRIDGE_PLUGIN_SRC_REL,
			patchAndroidFilePathsXml,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();

		// 1. Android staging: MainActivity + file_paths.xml + NaiaExtBridgePlugin.java
		const androidStageDir = createTempDir("naia-stage-ext-android-");
		const javaMainPath = join(
			androidStageDir,
			"android/app/src/main/java/land/naia/app/MainActivity.java",
		);
		const filePathsPath = join(androidStageDir, ANDROID_FILE_PATHS_XML_REL);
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

		const stagedJavaPath = join(
			androidStageDir,
			ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
		);
		expect(existsSync(stagedJavaPath)).toBe(true);
		const javaSrc = readFileSync(stagedJavaPath, "utf8");
		expect(javaSrc).toContain("package land.naia.capacitor.ext;");
		expect(javaSrc).toContain('@CapacitorPlugin(name = "NaiaExtBridge")');
		expect(javaSrc).toContain("public void prepareTwoPhaseSave(");
		expect(javaSrc).toContain("public void commitTwoPhaseSave(");
		expect(javaSrc).toContain("public void abortTwoPhaseSave(");
		expect(javaSrc).not.toContain("void stageAtomicExport(");
		expect(javaSrc).toContain('res.put("shared", false)');
		expect(javaSrc).toContain('res.put("launched", true)');
		expect(javaSrc).toContain('res.put("completionStatus", "launched")');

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

		const stagedSwiftPath = join(iosStageDir, IOS_EXT_BRIDGE_PLUGIN_DEST_REL);
		expect(existsSync(stagedSwiftPath)).toBe(true);
		const swiftSrc = readFileSync(stagedSwiftPath, "utf8");
		expect(swiftSrc).toContain('public let identifier = "NaiaExtBridgePlugin"');
		expect(swiftSrc).toContain('public let jsName = "NaiaExtBridge"');
		expect(swiftSrc).toContain("func stageAtomicExport(");
		expect(swiftSrc).toContain("func presentAtomicExport(");
		expect(swiftSrc).toContain("func cleanupAtomicExport(");
		expect(swiftSrc).not.toContain("func prepareTwoPhaseSave(");
		expect(swiftSrc).toContain("ALREADY_PRESENTING");
		expect(swiftSrc).toContain("popoverPresentationController");
		expect(swiftSrc).toContain("isExcludedFromBackup = true");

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

		// Slice 7 r1 blocker invariants on staged native plugin sources:
		// (1) Swift CFBooleanGetTypeID check without `raw is Bool`
		expect(swiftSrc).toContain("CFGetTypeID(num) == CFBooleanGetTypeID()");
		expect(swiftSrc).not.toContain("if raw is Bool");
		// (2) True LRU lastAccessedAtMs tracking & eviction in both Android Java & iOS Swift
		expect(swiftSrc).toContain("let lastAccessedAtMs: Int64");
		expect(swiftSrc).toContain("updatedLastAccessedAtMs");
		expect(swiftSrc).toContain("return $0.lastAccessedAtMs > $1.lastAccessedAtMs");
		expect(javaSrc).toContain("final long lastAccessedAtMs;");
		expect(javaSrc).toContain("updatedLastAccessedAtMs");
		expect(javaSrc).toContain(
			"Long.compare(b.lastAccessedAtMs, a.lastAccessedAtMs)",
		);
		// (3) iOS occupied / unavailable viewController guard + present() completion refusal check
		expect(swiftSrc).toContain("viewController.viewIfLoaded?.window != nil");
		expect(swiftSrc).toContain("viewController.presentedViewController == nil");
		expect(swiftSrc).toContain("picker?.presentingViewController == nil");
		expect(swiftSrc).toContain("activityVC?.presentingViewController == nil");
	});

	it("creates res/xml/file_paths.xml when absent during Android staging and injects FileProvider into AndroidManifest.xml idempotently", async () => {
		const {
			ANDROID_FILE_PATHS_XML_REL,
			patchAndroidFilePathsXml,
			patchAndroidManifestFileProvider,
			stageCapacitorApp,
		} = await loadStageModule();
		const distDir = createDistWithManifest();
		const androidStageDir = createTempDir("naia-stage-android-no-filepaths-");
		const manifestPath = join(
			androidStageDir,
			"android/app/src/main/AndroidManifest.xml",
		);
		const filePathsPath = join(androidStageDir, ANDROID_FILE_PATHS_XML_REL);

		// Intentionally do NOT create res/xml/file_paths.xml before staging.
		mkdirSync(join(androidStageDir, "android/app/src/main"), {
			recursive: true,
		});
		writeFileSync(
			manifestPath,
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
		expect(existsSync(filePathsPath)).toBe(false);

		const result = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		expect(result.applied).toBe(true);

		// file_paths.xml MUST be created even when absent before staging
		expect(existsSync(filePathsPath)).toBe(true);
		const createdFilePaths = readFileSync(filePathsPath, "utf8");
		expect(createdFilePaths).toContain('<?xml version="1.0" encoding="utf-8"?>');
		expect(createdFilePaths).toContain(
			'<paths xmlns:android="http://schemas.android.com/apk/res/android">',
		);
		expect(createdFilePaths).toContain(
			'<cache-path name="naia_ext_share" path="ext-share/" />',
		);
		expect(patchAndroidFilePathsXml(createdFilePaths)).toBe(createdFilePaths);

		// AndroidManifest.xml MUST declare FileProvider referencing @xml/file_paths
		const patchedManifest = readFileSync(manifestPath, "utf8");
		expect(patchedManifest).toContain(
			'android:name="androidx.core.content.FileProvider"',
		);
		expect(patchedManifest).toContain(
			'android:authorities="${applicationId}.fileprovider"',
		);
		expect(patchedManifest).toContain('android:resource="@xml/file_paths"');

		// Idempotency: re-patching or re-staging does not duplicate FileProvider
		expect(patchAndroidManifestFileProvider(patchedManifest)).toBe(
			patchedManifest,
		);
		stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir: androidStageDir,
			releaseTag: "v0.1.0-slice3b-test",
			appId: "land.naia.app",
			appName: "Naia",
		});
		const restagedManifest = readFileSync(manifestPath, "utf8");
		expect(
			restagedManifest.match(/androidx\.core\.content\.FileProvider/g)?.length,
		).toBe(1);
		expect(readFileSync(filePathsPath, "utf8")).toBe(createdFilePaths);
	});
});
