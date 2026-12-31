import { spawnSync } from "node:child_process";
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
import { afterEach, describe, expect, it } from "vitest";
import { generateBundleManifest } from "../generate-bundle-manifest.mjs";
import {
	ALLOW_NAVIGATION_HOSTS,
	ANDROID_LAN_PLUGIN_DEST_REL,
	ANDROID_LAN_PLUGIN_SRC_REL,
	ANDROID_VOICE_PLUGIN_DEST_REL,
	ANDROID_VOICE_PLUGIN_SRC_REL,
	APP_ID,
	APP_NAME,
	IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL,
	IOS_LAN_PLUGIN_DEST_REL,
	IOS_LAN_PLUGIN_SRC_REL,
	OAUTH_DEEP_LINK_URL,
	buildCapacitorConfigForPlatform,
	createCapacitorStagingPlan,
	parseCliArgs,
	patchAndroidMainActivityPlugins,
	patchAndroidManifestOAuth,
	patchIosInfoPlistOAuth,
	patchIosMainStoryboard,
	patchIosXcodePbxproj,
	renderIosBridgeViewControllerSwift,
	stageCapacitorApp,
} from "../stage-capacitor-app.mjs";

const STAGE_SCRIPT = resolve(import.meta.dirname, "../stage-capacitor-app.mjs");

const tempDirs = [];

function createTempDir(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function createDistFixture() {
	const distDir = createTempDir("naia-stage-params-dist-");
	mkdirSync(join(distDir, "assets"), { recursive: true });
	writeFileSync(
		join(distDir, "index.html"),
		"<!doctype html><html><head><title>Naia</title></head><body></body></html>",
		"utf8",
	);
	writeFileSync(
		join(distDir, "assets", "app.js"),
		"export const ok = true;\n",
		"utf8",
	);
	generateBundleManifest({
		outDir: distDir,
		target: "mobile",
		shellVersion: "0.2.6",
		releaseTag: "web-v0.2.6",
		gitSha: "4d004cb8",
	});
	return distDir;
}

const SAMPLE_ANDROID_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity">
        </activity>
    </application>
</manifest>
`;

const SAMPLE_IOS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
</dict>
</plist>
`;

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("stage-capacitor-app.mjs parameterization", () => {
	it("preserves exact land.naia.app defaults for backward compatibility", () => {
		const androidCfg = buildCapacitorConfigForPlatform("android");
		expect(androidCfg.appId).toBe(APP_ID);
		expect(androidCfg.appName).toBe(APP_NAME);
		expect(androidCfg.server.allowNavigation).toEqual([
			...ALLOW_NAVIGATION_HOSTS,
		]);
		expect(androidCfg.server.androidScheme).toBe("https");
		expect(androidCfg.android.allowMixedContent).toBe(false);
		expect(androidCfg.plugins.NaiaBridge).toEqual({
			voiceEnabled: true,
			screenProtection: { flagSecureAndroid: false },
		});

		const iosCfg = buildCapacitorConfigForPlatform("ios");
		expect(iosCfg.appId).toBe("land.naia.app");
		expect(iosCfg.server.iosScheme).toBe("capacitor");
		expect(iosCfg.packageClassList).toBeUndefined();
		expect(OAUTH_DEEP_LINK_URL).toBe("land.naia.app://auth/callback");

		const iosTeamCfg = buildCapacitorConfigForPlatform("ios", {
			appId: "io.naia.team",
			voiceEnabled: false,
		});
		expect(iosTeamCfg.packageClassList).toBeUndefined();
		expect(ANDROID_LAN_PLUGIN_SRC_REL.endsWith(".java")).toBe(true);
		expect(ANDROID_LAN_PLUGIN_DEST_REL.endsWith(".java")).toBe(true);
		expect(ANDROID_VOICE_PLUGIN_SRC_REL.endsWith(".java")).toBe(true);
		expect(ANDROID_VOICE_PLUGIN_DEST_REL.endsWith(".java")).toBe(true);
		expect(IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL).toBe(
			"ios/App/App/NaiaBridgeViewController.swift",
		);
	});

	it("parameterizes land.naia.word for Android & iOS including OAuth manifest/plist patching", () => {
		const distDir = createDistFixture();
		const stageDir = createTempDir("naia-word-stage-");

		mkdirSync(join(stageDir, "android/app/src/main"), { recursive: true });
		writeFileSync(
			join(stageDir, "android/app/src/main/AndroidManifest.xml"),
			SAMPLE_ANDROID_MANIFEST,
			"utf8",
		);

		const res = stageCapacitorApp({
			platform: "android",
			distDir,
			stageDir,
			appId: "land.naia.word",
			appName: "Naia Word",
			oauthCallbackUrl: "land.naia.word://auth/callback",
			allowNavigationHosts: ["word.naia.land", "api.naia.land"],
			voiceEnabled: true,
		});

		expect(res.applied).toBe(true);
		expect(res.plan.capacitorConfig.appId).toBe("land.naia.word");
		expect(res.plan.capacitorConfig.appName).toBe("Naia Word");
		expect(res.plan.capacitorConfig.server.allowNavigation).toEqual([
			"word.naia.land",
			"api.naia.land",
		]);
		expect(res.plan.capacitorConfig.plugins.NaiaBridge.voiceEnabled).toBe(true);
		expect(res.plan.deepLink.scheme).toBe("land.naia.word");
		expect(res.plan.deepLink.url).toBe("land.naia.word://auth/callback");

		const manifestXml = readFileSync(
			join(stageDir, "android/app/src/main/AndroidManifest.xml"),
			"utf8",
		);
		expect(manifestXml).toContain('android:scheme="land.naia.word"');
		// Idempotent on second patch
		expect(
			patchAndroidManifestOAuth(manifestXml, {
				appId: "land.naia.word",
				oauthCallbackUrl: "land.naia.word://auth/callback",
			}),
		).toBe(manifestXml);

		const iosPlist = patchIosInfoPlistOAuth(SAMPLE_IOS_PLIST, {
			appId: "land.naia.word",
			oauthCallbackUrl: "land.naia.word://auth/callback",
		});
		expect(iosPlist).toContain("<string>land.naia.word</string>");
		expect(
			patchIosInfoPlistOAuth(iosPlist, {
				appId: "land.naia.word",
				oauthCallbackUrl: "land.naia.word://auth/callback",
			}),
		).toBe(iosPlist);
	});

	it("defaults voiceEnabled to false for io.naia.team and records flagSecureAndroid via CLI & API", () => {
		const distDir = createDistFixture();
		const stageDir = join(createTempDir("naia-team-root-"), "stage");

		const plan = createCapacitorStagingPlan({
			platform: "android",
			distDir,
			stageDir,
			appId: "io.naia.team",
			appName: "Naia Team",
			allowNavigationHosts: ["team.naia.io", "api.naia.io"],
			flagSecureAndroid: true,
		});

		expect(plan.capacitorConfig.appId).toBe("io.naia.team");
		expect(plan.capacitorConfig.appName).toBe("Naia Team");
		expect(plan.capacitorConfig.plugins.NaiaBridge).toEqual({
			voiceEnabled: false,
			screenProtection: { flagSecureAndroid: true },
		});
		expect(plan.deepLink.scheme).toBe("io.naia.team");
		expect(plan.deepLink.url).toBe("io.naia.team://auth/callback");

		const cli = spawnSync(
			process.execPath,
			[
				STAGE_SCRIPT,
				"--platform",
				"ios",
				"--dist-dir",
				distDir,
				"--stage-dir",
				stageDir,
				"--app-id",
				"io.naia.team",
				"--app-name",
				"Naia Team",
				"--oauth-callback-url",
				"io.naia.team://auth/callback",
				"--allow-navigation",
				"team.naia.io,api.naia.io",
				"--voice-enabled",
				"false",
				"--flag-secure-android",
				"true",
				"--plan-only",
			],
			{ encoding: "utf8" },
		);

		expect(cli.status).toBe(0);
		const parsed = JSON.parse(cli.stdout);
		expect(parsed.applied).toBe(false);
		expect(parsed.plan.capacitorConfig.appId).toBe("io.naia.team");
		expect(parsed.plan.capacitorConfig.appName).toBe("Naia Team");
		expect(parsed.plan.capacitorConfig.server.allowNavigation).toEqual([
			"team.naia.io",
			"api.naia.io",
		]);
		expect(parsed.plan.capacitorConfig.plugins.NaiaBridge).toEqual({
			voiceEnabled: false,
			screenProtection: { flagSecureAndroid: true },
		});
		expect(parsed.plan.deepLink.CFBundleURLSchemes).toEqual(["io.naia.team"]);
		expect(parsed.plan.lanBridgePlugin).toEqual({
			name: "NaiaLanBridge",
			platform: "ios",
			sourceRelativePath: IOS_LAN_PLUGIN_SRC_REL,
			destRelativePath: IOS_LAN_PLUGIN_DEST_REL,
		});
		expect(plan.lanBridgePlugin).toEqual({
			name: "NaiaLanBridge",
			platform: "android",
			sourceRelativePath: ANDROID_LAN_PLUGIN_SRC_REL,
			destRelativePath: ANDROID_LAN_PLUGIN_DEST_REL,
		});
		expect(plan.capacitorConfig.android.allowMixedContent).toBe(false);
		expect(plan.capacitorConfig.server.androidScheme).toBe("https");
	});

	it("rejects invalid appId, oauthCallbackUrl, allowNavigation, and boolean flags fail-closed", () => {
		expect(() =>
			buildCapacitorConfigForPlatform("android", { appId: "INVALID" }),
		).toThrow();
		expect(() =>
			buildCapacitorConfigForPlatform("android", {
				oauthCallbackUrl: "https://evil.example/auth/callback",
			}),
		).toThrow();
		expect(() =>
			buildCapacitorConfigForPlatform("android", {
				allowNavigationHosts: ["https://bad-scheme.example"],
			}),
		).toThrow();
		expect(() => parseCliArgs(["--voice-enabled", "maybe"])).toThrow();
		expect(() => parseCliArgs(["--flag-secure-android", "1"])).toThrow();
	});

	it("exports patchAndroidMainActivityPlugins, renderIosBridgeViewControllerSwift, patchIosMainStoryboard, and patchIosXcodePbxproj with idempotent behavior", () => {
		const javaSrc = [
			"package land.naia.app;",
			"import com.getcapacitor.BridgeActivity;",
			"public class MainActivity extends BridgeActivity {}",
			"",
		].join("\n");
		const patchedJava = patchAndroidMainActivityPlugins(javaSrc, {
			isKotlin: false,
			includeLanPlugin: true,
			includeVoicePlugin: true,
		});
		expect(patchedJava).toContain("registerPlugin(NaiaLanBridgePlugin.class);");
		expect(patchedJava).toContain(
			"registerPlugin(NaiaVoiceAudioPlugin.class);",
		);
		expect(
			patchAndroidMainActivityPlugins(patchedJava, {
				isKotlin: false,
				includeLanPlugin: true,
				includeVoicePlugin: true,
			}),
		).toBe(patchedJava);

		const bridgeVcLanOnly = renderIosBridgeViewControllerSwift({
			includeLanPlugin: true,
			includeVoicePlugin: false,
		});
		expect(bridgeVcLanOnly).toContain(
			"bridge?.registerPluginInstance(NaiaLanBridgePlugin())",
		);
		expect(bridgeVcLanOnly).not.toContain("NaiaVoiceAudioPlugin");

		const bridgeVcBoth = renderIosBridgeViewControllerSwift({
			includeLanPlugin: true,
			includeVoicePlugin: true,
		});
		expect(bridgeVcBoth).toContain(
			"bridge?.registerPluginInstance(NaiaLanBridgePlugin())",
		);
		expect(bridgeVcBoth).toContain(
			"bridge?.registerPluginInstance(NaiaVoiceAudioPlugin())",
		);

		const sampleStoryboard =
			'<viewController id="BYZ-38-t0r" customClass="CAPBridgeViewController" sceneMemberID="viewController"/>';
		const patchedStoryboard = patchIosMainStoryboard(sampleStoryboard);
		expect(patchedStoryboard).toBe(
			'<viewController id="BYZ-38-t0r" customClass="NaiaBridgeViewController" customModule="App" customModuleProvider="target" sceneMemberID="viewController"/>',
		);
		expect(patchIosMainStoryboard(patchedStoryboard)).toBe(patchedStoryboard);

		const minimalPbx = [
			"/* Begin PBXBuildFile section */",
			"/* End PBXBuildFile section */",
			"/* Begin PBXFileReference section */",
			"/* End PBXFileReference section */",
			"/* Begin PBXGroup section */",
			"\t\t504EC3061FED79650016851F /* App */ = {",
			"\t\t\tisa = PBXGroup;",
			"\t\t\tchildren = (",
			"\t\t\t);",
			"\t\t};",
			"/* End PBXGroup section */",
			"/* Begin PBXSourcesBuildPhase section */",
			"\t\t504EC3001FED79650016851F /* Sources */ = {",
			"\t\t\tisa = PBXSourcesBuildPhase;",
			"\t\t\tfiles = (",
			"\t\t\t);",
			"\t\t};",
			"/* End PBXSourcesBuildPhase section */",
		].join("\n");
		const patchedPbx = patchIosXcodePbxproj(minimalPbx, {
			includeLanPlugin: true,
			includeVoicePlugin: false,
		});
		expect(patchedPbx).toContain("NaiaBridgeViewController.swift");
		expect(patchedPbx).toContain("Plugins/NaiaLanBridgePlugin.swift");
		expect(patchedPbx).not.toContain("NaiaVoiceAudioPlugin.swift");
		expect(
			patchIosXcodePbxproj(patchedPbx, {
				includeLanPlugin: true,
				includeVoicePlugin: false,
			}),
		).toBe(patchedPbx);
	});
});
