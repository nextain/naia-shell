#!/usr/bin/env node
/**
 * Multiplatform Capacitor staging helper for naia-shell (Android & iOS parity).
 *
 * Operates exclusively inside an isolated staging directory without touching
 * `packages/shell/package.json` or `pnpm-lock.yaml`. Validates `index.html` and
 * `bundle-manifest.json` before staging. Supports `--plan-only` dry-run mode.
 */
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	BUNDLE_MANIFEST_FILENAME,
	isValidSemver,
	VALID_TARGETS,
	validateGitSha,
	validateReleaseTag,
} from "./generate-bundle-manifest.mjs";

export const VALID_PLATFORMS = Object.freeze(["android", "ios"]);
export const VALID_INSTANCES = Object.freeze(["dev", "prod"]);
export const APP_ID = "land.naia.app";
export const APP_NAME = "Naia";
export const OAUTH_DEEP_LINK_URL = "land.naia.app://auth/callback";
export const ALLOW_NAVIGATION_HOSTS = Object.freeze([
	"www.naia.land",
	"dev.naia.land",
	"api.naia.land",
	"api-dev.naia.land",
]);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const ANDROID_VOICE_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/android/NaiaVoiceAudioPlugin.java";
export const ANDROID_VOICE_PLUGIN_DEST_REL =
	"android/app/src/main/java/land/naia/capacitor/voice/NaiaVoiceAudioPlugin.java";
export const IOS_VOICE_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/ios/NaiaVoiceAudioPlugin.swift";
export const IOS_VOICE_PLUGIN_DEST_REL =
	"ios/App/App/Plugins/NaiaVoiceAudioPlugin.swift";

export const ANDROID_LAN_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/android/NaiaLanBridgePlugin.java";
export const ANDROID_LAN_PLUGIN_DEST_REL =
	"android/app/src/main/java/land/naia/capacitor/lan/NaiaLanBridgePlugin.java";
export const IOS_LAN_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/ios/NaiaLanBridgePlugin.swift";
export const IOS_LAN_PLUGIN_DEST_REL =
	"ios/App/App/Plugins/NaiaLanBridgePlugin.swift";

export const ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/android/NaiaExtBridgePlugin.java";
export const ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL =
	"android/app/src/main/java/land/naia/capacitor/ext/NaiaExtBridgePlugin.java";
export const ANDROID_EXT_BRIDGE_TEST_SRC_REL =
	"packages/capacitor-native-bridge/native/android/NaiaExtBridgeDraftStoreTest.java";
export const ANDROID_EXT_BRIDGE_TEST_DEST_REL =
	"android/app/src/test/java/land/naia/capacitor/ext/NaiaExtBridgeDraftStoreTest.java";
export const ANDROID_EXT_SHARE_PROVIDER_SRC_REL =
	"packages/capacitor-native-bridge/native/android/NaiaExtShareFileProvider.java";
export const ANDROID_EXT_SHARE_PROVIDER_DEST_REL =
	"android/app/src/main/java/land/naia/capacitor/ext/NaiaExtShareFileProvider.java";
export const IOS_EXT_BRIDGE_PLUGIN_SRC_REL =
	"packages/capacitor-native-bridge/native/ios/NaiaExtBridgePlugin.swift";
export const IOS_EXT_BRIDGE_PLUGIN_DEST_REL =
	"ios/App/App/Plugins/NaiaExtBridgePlugin.swift";
export const IOS_EXT_BRIDGE_TEST_SRC_REL =
	"packages/capacitor-native-bridge/native/ios/NaiaExtBridgePluginTests.swift";
export const IOS_EXT_BRIDGE_TEST_DEST_REL =
	"ios/App/AppTests/NaiaExtBridgePluginTests.swift";

export const ANDROID_EXT_FILE_PATHS_XML_REL =
	"android/app/src/main/res/xml/naia_ext_file_paths.xml";
export const ANDROID_FILE_PATHS_XML_REL = ANDROID_EXT_FILE_PATHS_XML_REL;

export const IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL =
	"ios/App/App/NaiaBridgeViewController.swift";

const IOS_MAIN_STORYBOARD_REL = "ios/App/App/Base.lproj/Main.storyboard";
const ANDROID_STALE_KT_PLUGIN_DEST_RELS = Object.freeze([
	"android/app/src/main/java/land/naia/capacitor/lan/NaiaLanBridgePlugin.kt",
	"android/app/src/main/java/land/naia/capacitor/voice/NaiaVoiceAudioPlugin.kt",
]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const REVERSE_DNS_APP_ID_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const OAUTH_CALLBACK_URL_RE = /^([a-z][a-z0-9+.-]*):\/\/auth\/callback$/;
const NAV_HOST_RE =
	/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export const KNOWN_APP_IDS = Object.freeze([
	"land.naia.app",
	"land.naia.word",
	"io.naia.team",
]);

export function validateAppId(appId) {
	if (typeof appId !== "string" || !REVERSE_DNS_APP_ID_RE.test(appId.trim())) {
		throw new Error(
			`Invalid --app-id "${String(appId)}": expected reverse-DNS identifier (e.g. land.naia.app, land.naia.word, io.naia.team)`,
		);
	}
	return appId.trim();
}

export function validateAppName(appName) {
	if (typeof appName !== "string" || appName.trim().length === 0) {
		throw new Error("Invalid --app-name: non-empty string is required");
	}
	return appName.trim();
}

export function parseOAuthCallbackUrl(oauthCallbackUrl) {
	if (typeof oauthCallbackUrl !== "string") {
		throw new Error(
			"Invalid --oauth-callback-url: expected <scheme>://auth/callback",
		);
	}
	const trimmed = oauthCallbackUrl.trim();
	const match = OAUTH_CALLBACK_URL_RE.exec(trimmed);
	if (!match) {
		throw new Error(
			`Invalid --oauth-callback-url "${oauthCallbackUrl}": must match <scheme>://auth/callback`,
		);
	}
	return { url: trimmed, scheme: match[1] };
}

export function validateAllowNavigationHosts(hosts) {
	if (!Array.isArray(hosts) || hosts.length === 0) {
		throw new Error(
			"Invalid --allow-navigation: at least one hostname is required",
		);
	}
	const normalized = [];
	for (const raw of hosts) {
		if (typeof raw !== "string") {
			throw new Error(
				`Invalid --allow-navigation host "${String(raw)}": expected hostname`,
			);
		}
		const trimmed = raw.trim();
		if (!NAV_HOST_RE.test(trimmed)) {
			throw new Error(
				`Invalid --allow-navigation host "${raw}": expected valid hostname without scheme or path`,
			);
		}
		if (!normalized.includes(trimmed)) {
			normalized.push(trimmed);
		}
	}
	return normalized;
}

function parseBooleanOption(value, flagName) {
	if (typeof value === "boolean") {
		return value;
	}
	if (value === "true") return true;
	if (value === "false") return false;
	throw new Error(
		`Invalid --${flagName} "${String(value)}": expected "true" or "false"`,
	);
}

function resolveBridgeOverrides(options = {}) {
	const appId =
		options.appId !== undefined ? validateAppId(options.appId) : APP_ID;
	const appName =
		options.appName !== undefined ? validateAppName(options.appName) : APP_NAME;
	const rawCallbackUrl =
		options.oauthCallbackUrl !== undefined
			? options.oauthCallbackUrl
			: `${appId}://auth/callback`;
	const { url: oauthCallbackUrl, scheme: oauthScheme } =
		parseOAuthCallbackUrl(rawCallbackUrl);
	const allowNavigationHosts =
		options.allowNavigationHosts !== undefined
			? validateAllowNavigationHosts(options.allowNavigationHosts)
			: [...ALLOW_NAVIGATION_HOSTS];
	const voiceEnabled =
		options.voiceEnabled !== undefined
			? parseBooleanOption(options.voiceEnabled, "voice-enabled")
			: appId !== "io.naia.team";
	const flagSecureAndroid =
		options.flagSecureAndroid !== undefined
			? parseBooleanOption(options.flagSecureAndroid, "flag-secure-android")
			: false;

	return {
		appId,
		appName,
		oauthCallbackUrl,
		oauthScheme,
		allowNavigationHosts,
		voiceEnabled,
		flagSecureAndroid,
	};
}

export function validateStagedManifest(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("Invalid bundle-manifest.json: expected JSON object");
	}
	if (raw.manifestVersion !== 1) {
		throw new Error(
			`Invalid bundle-manifest.json: unsupported manifestVersion ${String(raw.manifestVersion)}`,
		);
	}
	if (!isValidSemver(raw.shellVersion)) {
		throw new Error("Invalid bundle-manifest.json: invalid shellVersion");
	}
	const releaseTag = validateReleaseTag(raw.releaseTag);
	const gitSha = validateGitSha(raw.gitSha);
	if (
		typeof raw.builtAt !== "string" ||
		raw.builtAt.trim().length === 0 ||
		Number.isNaN(Date.parse(raw.builtAt))
	) {
		throw new Error("Invalid bundle-manifest.json: invalid builtAt");
	}
	if (!VALID_TARGETS.includes(raw.target)) {
		throw new Error(
			`Invalid bundle-manifest.json: invalid target ${String(raw.target)}`,
		);
	}
	if (
		typeof raw.bridgeProtocolVersion !== "number" ||
		!Number.isInteger(raw.bridgeProtocolVersion) ||
		raw.bridgeProtocolVersion < 1
	) {
		throw new Error(
			"Invalid bundle-manifest.json: bridgeProtocolVersion must be a positive integer",
		);
	}
	if (!isValidSemver(raw.minBridgeVersion)) {
		throw new Error("Invalid bundle-manifest.json: invalid minBridgeVersion");
	}
	if (
		typeof raw.stateSchemaVersion !== "number" ||
		!Number.isInteger(raw.stateSchemaVersion) ||
		raw.stateSchemaVersion < 1
	) {
		throw new Error(
			"Invalid bundle-manifest.json: stateSchemaVersion must be a positive integer",
		);
	}
	if (raw.offlineCapable !== true) {
		throw new Error(
			"Invalid bundle-manifest.json: offlineCapable must be true",
		);
	}
	if (
		typeof raw.indexSha256 !== "string" ||
		!SHA256_HEX_RE.test(raw.indexSha256)
	) {
		throw new Error("Invalid bundle-manifest.json: invalid indexSha256");
	}
	if (!Number.isInteger(raw.assetCount) || raw.assetCount < 1) {
		throw new Error("Invalid bundle-manifest.json: assetCount must be >= 1");
	}
	return {
		manifestVersion: 1,
		shellVersion: raw.shellVersion,
		releaseTag,
		gitSha,
		builtAt: raw.builtAt,
		target: raw.target,
		bridgeProtocolVersion: raw.bridgeProtocolVersion,
		minBridgeVersion: raw.minBridgeVersion,
		stateSchemaVersion: raw.stateSchemaVersion,
		offlineCapable: true,
		indexSha256: raw.indexSha256,
		assetCount: raw.assetCount,
	};
}

export function buildCapacitorConfigForPlatform(platform, options = {}) {
	if (!VALID_PLATFORMS.includes(platform)) {
		throw new Error(
			`Invalid platform: expected one of ${VALID_PLATFORMS.join(", ")}`,
		);
	}
	const resolved = resolveBridgeOverrides(options);
	const base = {
		appId: resolved.appId,
		appName: resolved.appName,
		webDir: "dist-web",
		server: {
			allowNavigation: [...resolved.allowNavigationHosts],
		},
		plugins: {
			NaiaBridge: {
				voiceEnabled: resolved.voiceEnabled,
				screenProtection: {
					flagSecureAndroid: resolved.flagSecureAndroid,
				},
			},
		},
	};
	if (platform === "android") {
		return {
			...base,
			server: {
				...base.server,
				androidScheme: "https",
			},
			android: {
				allowMixedContent: false,
			},
		};
	}
	return {
		...base,
		server: {
			...base.server,
			iosScheme: "capacitor",
		},
		ios: {
			contentInset: "automatic",
			scheme: "App",
		},
	};
}

export function patchAndroidManifestOAuth(xml, options = {}) {
	const resolved = resolveBridgeOverrides(options);
	const scheme = resolved.oauthScheme;
	if (xml.includes(`android:scheme="${scheme}"`)) return xml;
	const intent = [
		"            <intent-filter>",
		'                <action android:name="android.intent.action.VIEW" />',
		'                <category android:name="android.intent.category.DEFAULT" />',
		'                <category android:name="android.intent.category.BROWSABLE" />',
		`                <data android:scheme="${scheme}" android:host="auth" android:pathPrefix="/callback" />`,
		"            </intent-filter>",
		"        </activity>",
	].join("\n");
	return xml.replace("</activity>", intent);
}

export function patchAndroidManifestFileProvider(xml) {
	if (
		xml.includes("land.naia.capacitor.ext.NaiaExtShareFileProvider") &&
		xml.includes("${applicationId}.naia.ext.fileprovider")
	) {
		return xml;
	}
	if (!xml.includes("</application>")) {
		return xml;
	}
	const providerBlock = [
		"        <provider",
		'            android:name="land.naia.capacitor.ext.NaiaExtShareFileProvider"',
		'            android:authorities="${applicationId}.naia.ext.fileprovider"',
		'            android:exported="false"',
		'            android:grantUriPermissions="true">',
		"            <meta-data",
		'                android:name="android.support.FILE_PROVIDER_PATHS"',
		'                android:resource="@xml/naia_ext_file_paths" />',
		"        </provider>",
		"    </application>",
	].join("\n");
	return xml.replace("</application>", providerBlock);
}

export function patchAndroidFilePathsXml(xml) {
	const input = typeof xml === "string" ? xml : "";
	if (
		input.includes('name="naia_ext_share"') ||
		input.includes('path="ext-share/"')
	) {
		return input;
	}
	const entry = '    <cache-path name="naia_ext_share" path="ext-share/" />';
	if (/<paths\b[^>]*\/>/.test(input)) {
		return input.replace(
			/<paths(\b[^>]*?)\s*\/>/,
			`<paths$1>\n${entry}\n</paths>`,
		);
	}
	if (input.includes("</paths>")) {
		return input.replace("</paths>", `${entry}\n</paths>`);
	}
	if (input.trim().length === 0) {
		return [
			'<?xml version="1.0" encoding="utf-8"?>',
			'<paths xmlns:android="http://schemas.android.com/apk/res/android">',
			entry,
			"</paths>",
			"",
		].join("\n");
	}
	return input;
}

export function patchAndroidAppBuildGradle(gradleContent) {
	if (typeof gradleContent !== "string") {
		return gradleContent;
	}
	if (gradleContent.includes("org.json:json")) {
		return gradleContent;
	}
	const depLine = "testImplementation 'org.json:json:20240303'";
	const singleLineEmpty = /^([ \t]*)dependencies\s*\{\s*\}/m;
	if (singleLineEmpty.test(gradleContent)) {
		return gradleContent.replace(
			singleLineEmpty,
			(_, indent) =>
				`${indent}dependencies {\n${indent}    ${depLine}\n${indent}}`,
		);
	}
	const depsBlockStart = /^([ \t]*)(dependencies\s*\{)/m;
	if (depsBlockStart.test(gradleContent)) {
		return gradleContent.replace(
			depsBlockStart,
			(_, indent, header) => `${indent}${header}\n${indent}    ${depLine}`,
		);
	}
	return gradleContent;
}

const ANDROID_LAN_PLUGIN_IMPORT = "land.naia.capacitor.lan.NaiaLanBridgePlugin";
const ANDROID_EXT_BRIDGE_PLUGIN_IMPORT =
	"land.naia.capacitor.ext.NaiaExtBridgePlugin";
const ANDROID_VOICE_PLUGIN_IMPORT =
	"land.naia.capacitor.voice.NaiaVoiceAudioPlugin";
const ANDROID_BUNDLE_IMPORT = "android.os.Bundle";

export function patchAndroidMainActivityPlugins(
	source,
	{
		isKotlin = false,
		includeLanPlugin = true,
		includeExtBridgePlugin = true,
		includeVoicePlugin = false,
	} = {},
) {
	const semi = isKotlin ? "" : ";";
	const lanReg = isKotlin
		? "registerPlugin(NaiaLanBridgePlugin::class.java)"
		: "registerPlugin(NaiaLanBridgePlugin.class);";
	const extBridgeReg = isKotlin
		? "registerPlugin(NaiaExtBridgePlugin::class.java)"
		: "registerPlugin(NaiaExtBridgePlugin.class);";
	const voiceReg = isKotlin
		? "registerPlugin(NaiaVoiceAudioPlugin::class.java)"
		: "registerPlugin(NaiaVoiceAudioPlugin.class);";

	// Strip existing managed plugin imports and registrations so re-staging is idempotent
	// and voiceEnabled=false cleanly removes NaiaVoiceAudioPlugin.
	let out = source
		.replace(
			/^[ \t]*import\s+land\.naia\.capacitor\.lan\.NaiaLanBridgePlugin;?[ \t]*\r?\n/gm,
			"",
		)
		.replace(
			/^[ \t]*import\s+land\.naia\.capacitor\.ext\.NaiaExtBridgePlugin;?[ \t]*\r?\n/gm,
			"",
		)
		.replace(
			/^[ \t]*import\s+land\.naia\.capacitor\.voice\.NaiaVoiceAudioPlugin;?[ \t]*\r?\n/gm,
			"",
		)
		.replace(
			/^[ \t]*registerPlugin\(\s*NaiaLanBridgePlugin(?:\.class|::class\.java)\s*\);?[ \t]*\r?\n/gm,
			"",
		)
		.replace(
			/^[ \t]*registerPlugin\(\s*NaiaExtBridgePlugin(?:\.class|::class\.java)\s*\);?[ \t]*\r?\n/gm,
			"",
		)
		.replace(
			/^[ \t]*registerPlugin\(\s*NaiaVoiceAudioPlugin(?:\.class|::class\.java)\s*\);?[ \t]*\r?\n/gm,
			"",
		);

	const desiredImports = [];
	if (
		(includeLanPlugin || includeExtBridgePlugin || includeVoicePlugin) &&
		!/^[ \t]*import\s+android\.os\.Bundle\b/m.test(out)
	) {
		desiredImports.push(`import ${ANDROID_BUNDLE_IMPORT}${semi}`);
	}
	if (includeLanPlugin) {
		desiredImports.push(`import ${ANDROID_LAN_PLUGIN_IMPORT}${semi}`);
	}
	if (includeExtBridgePlugin) {
		desiredImports.push(`import ${ANDROID_EXT_BRIDGE_PLUGIN_IMPORT}${semi}`);
	}
	if (includeVoicePlugin) {
		desiredImports.push(`import ${ANDROID_VOICE_PLUGIN_IMPORT}${semi}`);
	}

	if (desiredImports.length > 0) {
		const importMatches = [...out.matchAll(/^[ \t]*import\s+[^\r\n]+/gm)];
		if (importMatches.length > 0) {
			const lastImport = importMatches[importMatches.length - 1];
			const insertAt = lastImport.index + lastImport[0].length;
			out =
				out.slice(0, insertAt) +
				"\n" +
				desiredImports.join("\n") +
				out.slice(insertAt);
		} else {
			const pkgMatch = /^[ \t]*package\s+[^\r\n]+/m.exec(out);
			if (pkgMatch) {
				const insertAt = pkgMatch.index + pkgMatch[0].length;
				out =
					out.slice(0, insertAt) +
					"\n\n" +
					desiredImports.join("\n") +
					out.slice(insertAt);
			} else {
				out = `${desiredImports.join("\n")}\n${out}`;
			}
		}
	}

	const desiredRegs = [];
	if (includeLanPlugin) desiredRegs.push(lanReg);
	if (includeExtBridgePlugin) desiredRegs.push(extBridgeReg);
	if (includeVoicePlugin) desiredRegs.push(voiceReg);
	if (desiredRegs.length === 0) {
		return out;
	}

	const superOnCreateMatch = /^([ \t]*)super\.onCreate\(/m.exec(out);
	if (superOnCreateMatch) {
		const indent = superOnCreateMatch[1];
		const insertion = desiredRegs.map((line) => `${indent}${line}\n`).join("");
		return (
			out.slice(0, superOnCreateMatch.index) +
			insertion +
			out.slice(superOnCreateMatch.index)
		);
	}

	const onCreateMethod = isKotlin
		? [
				"    override fun onCreate(savedInstanceState: Bundle?) {",
				...desiredRegs.map((line) => `        ${line}`),
				"        super.onCreate(savedInstanceState)",
				"    }",
			].join("\n")
		: [
				"    @Override",
				"    public void onCreate(Bundle savedInstanceState) {",
				...desiredRegs.map((line) => `        ${line}`),
				"        super.onCreate(savedInstanceState);",
				"    }",
			].join("\n");

	if (/\{\s*\}/.test(out)) {
		return out.replace(/\{\s*\}/, `{\n${onCreateMethod}\n}`);
	}

	const lastCloseBrace = out.lastIndexOf("}");
	if (lastCloseBrace >= 0) {
		const before = out.slice(0, lastCloseBrace);
		const prefixNewline = before.endsWith("\n") ? "" : "\n";
		return `${before}${prefixNewline}${onCreateMethod}\n${out.slice(lastCloseBrace)}`;
	}

	// Bodyless Kotlin class declaration: `class MainActivity : BridgeActivity()`
	const trimmedEnd = out.trimEnd();
	return `${trimmedEnd} {\n${onCreateMethod}\n}\n`;
}

function findAndroidMainActivityPath(stageDir, appId) {
	const javaRoot = join(stageDir, "android/app/src/main/java");
	if (!existsSync(javaRoot) || !statSync(javaRoot).isDirectory()) {
		return null;
	}

	const packageDir = join(javaRoot, ...appId.split("."));
	for (const filename of ["MainActivity.java", "MainActivity.kt"]) {
		const candidate = join(packageDir, filename);
		if (existsSync(candidate) && statSync(candidate).isFile()) {
			return candidate;
		}
	}

	const stack = [javaRoot];
	while (stack.length > 0) {
		const dir = stack.pop();
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (
				entry.isFile() &&
				(entry.name === "MainActivity.java" || entry.name === "MainActivity.kt")
			) {
				return full;
			}
		}
	}
	return null;
}

export function renderIosBridgeViewControllerSwift({
	includeLanPlugin = true,
	includeExtBridgePlugin = true,
	includeVoicePlugin = false,
} = {}) {
	const registrations = [];
	if (includeLanPlugin) {
		registrations.push(
			"        bridge?.registerPluginInstance(NaiaLanBridgePlugin())",
		);
	}
	if (includeExtBridgePlugin) {
		registrations.push(
			"        bridge?.registerPluginInstance(NaiaExtBridgePlugin())",
		);
	}
	if (includeVoicePlugin) {
		registrations.push(
			"        bridge?.registerPluginInstance(NaiaVoiceAudioPlugin())",
		);
	}
	return [
		"import UIKit",
		"import Capacitor",
		"",
		"class NaiaBridgeViewController: CAPBridgeViewController {",
		"    override open func capacitorDidLoad() {",
		...registrations,
		"    }",
		"}",
		"",
	].join("\n");
}

export function patchIosMainStoryboard(storyboardXml) {
	return storyboardXml.replace(
		/<viewController\b[^>]*\bcustomClass="(?:CAPBridgeViewController|NaiaBridgeViewController)"[^>]*>/g,
		(tag) => {
			const cleaned = tag
				.replace(/\s+\bcustomModule="[^"]*"/g, "")
				.replace(/\s+\bcustomModuleProvider="[^"]*"/g, "");
			return cleaned.replace(
				/\bcustomClass="(?:CAPBridgeViewController|NaiaBridgeViewController)"/,
				'customClass="NaiaBridgeViewController" customModule="App" customModuleProvider="target"',
			);
		},
	);
}

const IOS_PBXPROJ_PLUGIN_SPECS = Object.freeze({
	bridgeViewController: {
		name: "NaiaBridgeViewController.swift",
		path: "NaiaBridgeViewController.swift",
		fileRefId: "A1A100030000000000000001",
		buildFileId: "A1A100030000000000000002",
	},
	lan: {
		name: "NaiaLanBridgePlugin.swift",
		path: "Plugins/NaiaLanBridgePlugin.swift",
		fileRefId: "A1A100010000000000000001",
		buildFileId: "A1A100010000000000000002",
	},
	voice: {
		name: "NaiaVoiceAudioPlugin.swift",
		path: "Plugins/NaiaVoiceAudioPlugin.swift",
		fileRefId: "A1A100020000000000000001",
		buildFileId: "A1A100020000000000000002",
	},
	extBridge: {
		name: "NaiaExtBridgePlugin.swift",
		path: "Plugins/NaiaExtBridgePlugin.swift",
		fileRefId: "A1A100040000000000000001",
		buildFileId: "A1A100040000000000000002",
	},
	extBridgeTests: {
		name: "NaiaExtBridgePluginTests.swift",
		path: "NaiaExtBridgePluginTests.swift",
		fileRefId: "A1A100050000000000000001",
		buildFileId: "A1A100050000000000000002",
	},
});

function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function removePbxprojPluginEntries(content, spec) {
	const nameRe = escapeRegExp(spec.name);
	const pathRe = escapeRegExp(spec.path);
	const lineRe = new RegExp(
		`^[ \\t]*(?:${spec.buildFileId}|${spec.fileRefId})[^\\r\\n]*\\r?\\n|^[ \\t]*[^\\r\\n]*(?:${pathRe}|/\\* ${nameRe}(?: in Sources)? \\*/)[^\\r\\n]*\\r?\\n`,
		"gm",
	);
	return content.replace(lineRe, "");
}

function getPbxSection(content, sectionName) {
	const startMarker = `/* Begin ${sectionName} section */`;
	const endMarker = `/* End ${sectionName} section */`;
	const startIdx = content.indexOf(startMarker);
	const endIdx = content.indexOf(endMarker);
	if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) return null;
	return content.slice(startIdx, endIdx);
}

function findExistingPbxFileRefId(fileRefSection, spec) {
	if (!fileRefSection) return null;
	const lineRe = /^[ \t]*([A-Fa-f0-9]{16,32})\b([^\r\n]*)$/gm;
	const commentMarker = `/* ${spec.name} */`;
	const escapedPath = escapeRegExp(spec.path);
	const pathRe = new RegExp(
		`\\bpath\\s*=\\s*(?:"${escapedPath}"|${escapedPath})\\s*;`,
	);
	let match = lineRe.exec(fileRefSection);
	while (match !== null) {
		const [, id, rest] = match;
		if (
			id === spec.fileRefId ||
			rest.includes(commentMarker) ||
			pathRe.test(rest)
		) {
			return id;
		}
		match = lineRe.exec(fileRefSection);
	}
	return null;
}

function findExistingPbxBuildFileId(buildSection, spec, effectiveFileRefId) {
	if (!buildSection) return null;
	const lineRe = /^[ \t]*([A-Fa-f0-9]{16,32})\b([^\r\n]*)$/gm;
	const commentMarker = `/* ${spec.name} in Sources */`;
	const escapedFileRefId = escapeRegExp(effectiveFileRefId);
	const fileRefRe = new RegExp(`\\bfileRef\\s*=\\s*${escapedFileRefId}\\b`);
	let match = lineRe.exec(buildSection);
	while (match !== null) {
		const [, id, rest] = match;
		if (
			id === spec.buildFileId ||
			fileRefRe.test(rest) ||
			rest.includes(commentMarker)
		) {
			return id;
		}
		match = lineRe.exec(buildSection);
	}
	return null;
}

function repairPbxBuildFileRef(content, buildFileId, effectiveFileRefId, spec) {
	const startMarker = "/* Begin PBXBuildFile section */";
	const endMarker = "/* End PBXBuildFile section */";
	const startIdx = content.indexOf(startMarker);
	const endIdx = content.indexOf(endMarker);
	if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) return content;

	const section = content.slice(startIdx, endIdx);
	const lineRe = new RegExp(
		`^([ \\t]*${escapeRegExp(buildFileId)}\\b[^\\r\\n]*)$`,
		"gm",
	);
	const repairedSection = section.replace(lineRe, (line) =>
		line.replace(
			/\bfileRef\s*=\s*([A-Fa-f0-9]{16,32})(?:\s*\/\*[^*]*\*\/)?\s*;/,
			(fileRefMatch, currentRefId) => {
				if (currentRefId === effectiveFileRefId) {
					return fileRefMatch;
				}
				return `fileRef = ${effectiveFileRefId} /* ${spec.name} */;`;
			},
		),
	);
	if (repairedSection === section) return content;
	return content.slice(0, startIdx) + repairedSection + content.slice(endIdx);
}

function upsertPbxGroupChild(childrenBody, effectiveFileRefId, spec) {
	const commentRe = new RegExp(
		`^([ \\t]*)([A-Fa-f0-9]{16,32})(\\s*/\\*\\s*${escapeRegExp(spec.name)}\\s*\\*/[^\\r\\n]*)$`,
		"gm",
	);
	let matchedComment = false;
	const repaired = childrenBody.replace(
		commentRe,
		(line, indent, currentId, rest) => {
			matchedComment = true;
			if (currentId === effectiveFileRefId) {
				return line;
			}
			return `${indent}${effectiveFileRefId}${rest}`;
		},
	);
	if (matchedComment) {
		return repaired;
	}
	if (
		childrenBody.includes(effectiveFileRefId) ||
		childrenBody.includes(spec.name)
	) {
		return childrenBody;
	}
	const trailingNewline = childrenBody.endsWith("\n") ? "" : "\n";
	return `${childrenBody}${trailingNewline}\t\t\t\t${effectiveFileRefId} /* ${spec.name} */,`;
}

function upsertPbxSourcesPhaseFile(filesBody, effectiveBuildFileId, spec) {
	const commentRe = new RegExp(
		`^([ \\t]*)([A-Fa-f0-9]{16,32})(\\s*/\\*\\s*${escapeRegExp(spec.name)} in Sources\\s*\\*/[^\\r\\n]*)$`,
		"gm",
	);
	let matchedComment = false;
	const repaired = filesBody.replace(
		commentRe,
		(line, indent, currentId, rest) => {
			matchedComment = true;
			if (currentId === effectiveBuildFileId) {
				return line;
			}
			return `${indent}${effectiveBuildFileId}${rest}`;
		},
	);
	if (matchedComment) {
		return repaired;
	}
	if (
		filesBody.includes(effectiveBuildFileId) ||
		filesBody.includes(`${spec.name} in Sources`)
	) {
		return filesBody;
	}
	const trailingNewline = filesBody.endsWith("\n") ? "" : "\n";
	return `${filesBody}${trailingNewline}\t\t\t\t${effectiveBuildFileId} /* ${spec.name} in Sources */,`;
}

function ensurePbxprojPluginEntries(content, spec) {
	let out = content;

	const fileRefSection = getPbxSection(out, "PBXFileReference") ?? "";
	const existingFileRefId = findExistingPbxFileRefId(fileRefSection, spec);
	const effectiveFileRefId = existingFileRefId ?? spec.fileRefId;
	if (existingFileRefId === null) {
		const fileRefLine = `\t\t${effectiveFileRefId} /* ${spec.name} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${spec.path}; sourceTree = "<group>"; };\n`;
		out = out.replace(
			/(\/\* End PBXFileReference section \*\/)/,
			`${fileRefLine}$1`,
		);
	}

	const buildSection = getPbxSection(out, "PBXBuildFile") ?? "";
	const existingBuildFileId = findExistingPbxBuildFileId(
		buildSection,
		spec,
		effectiveFileRefId,
	);
	const effectiveBuildFileId = existingBuildFileId ?? spec.buildFileId;
	if (existingBuildFileId === null) {
		const buildFileLine = `\t\t${effectiveBuildFileId} /* ${spec.name} in Sources */ = {isa = PBXBuildFile; fileRef = ${effectiveFileRefId} /* ${spec.name} */; };\n`;
		out = out.replace(
			/(\/\* End PBXBuildFile section \*\/)/,
			`${buildFileLine}$1`,
		);
	} else {
		out = repairPbxBuildFileRef(
			out,
			existingBuildFileId,
			effectiveFileRefId,
			spec,
		);
	}

	// Add or repair file reference in the App PBXGroup children list
	out = out.replace(
		/(\/\* App \*\/\s*=\s*\{\s*isa = PBXGroup;\s*children = \()([\s\S]*?)(\n[ \t]*\);)/,
		(_match, prefix, childrenBody, suffix) =>
			`${prefix}${upsertPbxGroupChild(childrenBody, effectiveFileRefId, spec)}${suffix}`,
	);

	// Add or repair build file in App target's PBXSourcesBuildPhase files list
	// (falling back to the first PBXSourcesBuildPhase only when no App PBXNativeTarget exists).
	const appSourcesPhaseId = findPbxNativeTargetSourcesPhaseId(out, "App");
	const sourcesPhaseRe = appSourcesPhaseId
		? new RegExp(
				`(${escapeRegExp(appSourcesPhaseId)}\\s*/\\*\\s*Sources\\s*\\*/\\s*=\\s*\\{[^}]*?isa = PBXSourcesBuildPhase;[^}]*?files = \\()([\\s\\S]*?)(\\n[ \\t]*\\);)`,
			)
		: /(isa = PBXSourcesBuildPhase;[\s\S]*?files = \()([\s\S]*?)(\n[ \t]*\);)/;
	out = out.replace(
		sourcesPhaseRe,
		(_match, prefix, filesBody, suffix) =>
			`${prefix}${upsertPbxSourcesPhaseFile(filesBody, effectiveBuildFileId, spec)}${suffix}`,
	);

	return out;
}

function findPbxNativeTargetSourcesPhaseId(content, targetName) {
	const targetSection = getPbxSection(content, "PBXNativeTarget") ?? content;
	const escapedName = escapeRegExp(targetName);
	const targetRe = new RegExp(
		`/\\* ${escapedName} \\*/\\s*=\\s*\\{[^}]*?isa = PBXNativeTarget;[^}]*?buildPhases = \\(([\\s\\S]*?)\\);`,
	);
	const targetMatch = targetRe.exec(targetSection);
	if (!targetMatch) return null;
	const sourcesMatch = /([A-F0-9]{16,32})\s*\/\*\s*Sources\s*\*\//.exec(
		targetMatch[1],
	);
	return sourcesMatch ? sourcesMatch[1] : null;
}

function hasPbxGroup(content, groupName) {
	const groupSection = getPbxSection(content, "PBXGroup") ?? content;
	const escapedName = escapeRegExp(groupName);
	return new RegExp(
		`/\\* ${escapedName} \\*/\\s*=\\s*\\{\\s*isa = PBXGroup;\\s*children = \\(`,
	).test(groupSection);
}

function ensurePbxprojAppTestsEntries(content, spec) {
	const hasGroup = hasPbxGroup(content, "AppTests");
	const sourcesPhaseId = findPbxNativeTargetSourcesPhaseId(content, "AppTests");
	if (!hasGroup && !sourcesPhaseId) {
		return content;
	}

	let out = content;

	const fileRefSection = getPbxSection(out, "PBXFileReference") ?? "";
	const existingFileRefId = findExistingPbxFileRefId(fileRefSection, spec);
	const effectiveFileRefId = existingFileRefId ?? spec.fileRefId;
	if (existingFileRefId === null) {
		const fileRefLine = `\t\t${effectiveFileRefId} /* ${spec.name} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${spec.path}; sourceTree = "<group>"; };\n`;
		out = out.replace(
			/(\/\* End PBXFileReference section \*\/)/,
			`${fileRefLine}$1`,
		);
	}

	if (hasGroup) {
		out = out.replace(
			/(\/\* AppTests \*\/\s*=\s*\{\s*isa = PBXGroup;\s*children = \()([\s\S]*?)(\n[ \t]*\);)/,
			(_match, prefix, childrenBody, suffix) =>
				`${prefix}${upsertPbxGroupChild(childrenBody, effectiveFileRefId, spec)}${suffix}`,
		);
	}

	if (sourcesPhaseId) {
		const buildSection = getPbxSection(out, "PBXBuildFile") ?? "";
		const existingBuildFileId = findExistingPbxBuildFileId(
			buildSection,
			spec,
			effectiveFileRefId,
		);
		const effectiveBuildFileId = existingBuildFileId ?? spec.buildFileId;
		if (existingBuildFileId === null) {
			const buildFileLine = `\t\t${effectiveBuildFileId} /* ${spec.name} in Sources */ = {isa = PBXBuildFile; fileRef = ${effectiveFileRefId} /* ${spec.name} */; };\n`;
			out = out.replace(
				/(\/\* End PBXBuildFile section \*\/)/,
				`${buildFileLine}$1`,
			);
		} else {
			out = repairPbxBuildFileRef(
				out,
				existingBuildFileId,
				effectiveFileRefId,
				spec,
			);
		}

		const phaseRe = new RegExp(
			`(${escapeRegExp(sourcesPhaseId)}\\s*/\\*\\s*Sources\\s*\\*/\\s*=\\s*\\{[^}]*?isa = PBXSourcesBuildPhase;[^}]*?files = \\()([\\s\\S]*?)(\\n[ \\t]*\\);)`,
		);
		out = out.replace(
			phaseRe,
			(_match, prefix, filesBody, suffix) =>
				`${prefix}${upsertPbxSourcesPhaseFile(filesBody, effectiveBuildFileId, spec)}${suffix}`,
		);
	}

	return out;
}

export function patchIosXcodePbxproj(
	pbxprojContent,
	{
		includeLanPlugin = true,
		includeExtBridgePlugin = true,
		includeVoicePlugin = false,
	} = {},
) {
	let out = ensurePbxprojPluginEntries(
		pbxprojContent,
		IOS_PBXPROJ_PLUGIN_SPECS.bridgeViewController,
	);

	if (includeLanPlugin) {
		out = ensurePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.lan);
	} else {
		out = removePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.lan);
	}

	if (includeExtBridgePlugin) {
		out = ensurePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.extBridge);
		out = ensurePbxprojAppTestsEntries(
			out,
			IOS_PBXPROJ_PLUGIN_SPECS.extBridgeTests,
		);
	} else {
		out = removePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.extBridge);
		out = removePbxprojPluginEntries(
			out,
			IOS_PBXPROJ_PLUGIN_SPECS.extBridgeTests,
		);
	}

	if (includeVoicePlugin) {
		out = ensurePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.voice);
	} else {
		out = removePbxprojPluginEntries(out, IOS_PBXPROJ_PLUGIN_SPECS.voice);
	}

	return out;
}

function findBalancedArrayBlock(xml, searchFrom) {
	const rest = xml.slice(searchFrom);
	const wsMatch = /^\s*/.exec(rest);
	const openStart = searchFrom + (wsMatch ? wsMatch[0].length : 0);
	const afterWs = xml.slice(openStart);

	const selfClosingMatch = /^<array\s*\/>/.exec(afterWs);
	if (selfClosingMatch) {
		const end = openStart + selfClosingMatch[0].length;
		return {
			selfClosing: true,
			openStart,
			openEnd: end,
			closeStart: end,
			closeEnd: end,
		};
	}

	const openMatch = /^<array>/.exec(afterWs);
	if (!openMatch) {
		return null;
	}

	const openEnd = openStart + openMatch[0].length;
	const tokenRe = /<array\s*\/>|<array>|<\/array>/g;
	tokenRe.lastIndex = openEnd;
	let depth = 1;
	let token = tokenRe.exec(xml);
	while (token !== null) {
		const text = token[0];
		if (text === "</array>") {
			depth -= 1;
			if (depth === 0) {
				return {
					selfClosing: false,
					openStart,
					openEnd,
					closeStart: token.index,
					closeEnd: token.index + text.length,
				};
			}
		} else if (text === "<array>") {
			depth += 1;
		}
		token = tokenRe.exec(xml);
	}
	return null;
}

function hasUrlSchemeInUrlTypes(urlTypesBody, scheme) {
	const schemesKeyRe = /<key>\s*CFBundleURLSchemes\s*<\/key>/g;
	let keyMatch = schemesKeyRe.exec(urlTypesBody);
	while (keyMatch !== null) {
		const arrayBlock = findBalancedArrayBlock(
			urlTypesBody,
			keyMatch.index + keyMatch[0].length,
		);
		if (arrayBlock && !arrayBlock.selfClosing) {
			const schemesBody = urlTypesBody.slice(
				arrayBlock.openEnd,
				arrayBlock.closeStart,
			);
			const stringRe = /<string>([^<]*)<\/string>/g;
			let strMatch = stringRe.exec(schemesBody);
			while (strMatch !== null) {
				if (strMatch[1].trim() === scheme) {
					return true;
				}
				strMatch = stringRe.exec(schemesBody);
			}
		}
		keyMatch = schemesKeyRe.exec(urlTypesBody);
	}
	return false;
}

export function patchIosInfoPlistOAuth(plistXml, options = {}) {
	const resolved = resolveBridgeOverrides(options);
	const scheme = resolved.oauthScheme;
	const urlName = resolved.appId;
	const urlTypeEntry = [
		"\t\t<dict>",
		"\t\t\t<key>CFBundleURLName</key>",
		`\t\t\t<string>${urlName}</string>`,
		"\t\t\t<key>CFBundleURLSchemes</key>",
		"\t\t\t<array>",
		`\t\t\t\t<string>${scheme}</string>`,
		"\t\t\t</array>",
		"\t\t</dict>",
	].join("\n");

	const urlTypesKeyMatch = /<key>\s*CFBundleURLTypes\s*<\/key>/.exec(plistXml);
	if (urlTypesKeyMatch) {
		const arrayBlock = findBalancedArrayBlock(
			plistXml,
			urlTypesKeyMatch.index + urlTypesKeyMatch[0].length,
		);
		if (!arrayBlock) {
			throw new Error(
				"Invalid iOS Info.plist: CFBundleURLTypes must be followed by a balanced <array>",
			);
		}
		if (arrayBlock.selfClosing) {
			return (
				plistXml.slice(0, arrayBlock.openStart) +
				`<array>\n${urlTypeEntry}\n\t</array>` +
				plistXml.slice(arrayBlock.closeEnd)
			);
		}
		const urlTypesBody = plistXml.slice(
			arrayBlock.openEnd,
			arrayBlock.closeStart,
		);
		if (hasUrlSchemeInUrlTypes(urlTypesBody, scheme)) {
			return plistXml;
		}
		const beforeClose = plistXml.slice(0, arrayBlock.closeStart);
		const closeIndentMatch = /[ \t]*$/.exec(beforeClose);
		const closeIndent = closeIndentMatch ? closeIndentMatch[0] : "";
		const prefix = beforeClose.slice(0, beforeClose.length - closeIndent.length);
		const leadingNewline =
			prefix.length > 0 && !prefix.endsWith("\n") ? "\n" : "";
		return (
			prefix +
			leadingNewline +
			urlTypeEntry +
			"\n" +
			(closeIndent || "\t") +
			plistXml.slice(arrayBlock.closeStart)
		);
	}

	const urlTypesBlock = [
		"\t<key>CFBundleURLTypes</key>",
		"\t<array>",
		urlTypeEntry,
		"\t</array>",
		"</dict>",
	].join("\n");
	const lastDictIndex = plistXml.lastIndexOf("</dict>");
	if (lastDictIndex === -1) {
		throw new Error("Invalid iOS Info.plist: missing closing </dict> tag");
	}
	const beforeLastDict = plistXml.slice(0, lastDictIndex);
	const leadingNewline =
		beforeLastDict.length > 0 && !beforeLastDict.endsWith("\n") ? "\n" : "";
	return (
		beforeLastDict +
		leadingNewline +
		urlTypesBlock +
		plistXml.slice(lastDictIndex + "</dict>".length)
	);
}

export function createCapacitorStagingPlan(options) {
	const {
		platform,
		distDir,
		stageDir,
		releaseTag,
		instance = "dev",
	} = options ?? {};

	if (!VALID_PLATFORMS.includes(platform)) {
		throw new Error(
			`Invalid --platform: expected one of ${VALID_PLATFORMS.join(", ")}`,
		);
	}
	if (!VALID_INSTANCES.includes(instance)) {
		throw new Error(
			`Invalid --instance: expected one of ${VALID_INSTANCES.join(", ")}`,
		);
	}
	if (typeof distDir !== "string" || distDir.trim().length === 0) {
		throw new Error("Invalid --dist-dir: path is required");
	}
	if (typeof stageDir !== "string" || stageDir.trim().length === 0) {
		throw new Error("Invalid --stage-dir: path is required");
	}

	const resolvedDistDir = resolve(distDir);
	if (!existsSync(resolvedDistDir) || !statSync(resolvedDistDir).isDirectory()) {
		throw new Error(`dist-dir does not exist or is not a directory: ${distDir}`);
	}

	const indexPath = join(resolvedDistDir, "index.html");
	if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
		throw new Error(`Missing required index.html in dist-dir`);
	}

	const manifestPath = join(resolvedDistDir, BUNDLE_MANIFEST_FILENAME);
	if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
		throw new Error(`Missing required ${BUNDLE_MANIFEST_FILENAME} in dist-dir`);
	}

	let rawManifest;
	try {
		rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch {
		throw new Error(`Malformed JSON in ${BUNDLE_MANIFEST_FILENAME}`);
	}
	const manifest = validateStagedManifest(rawManifest);

	const actualIndexSha256 = createHash("sha256")
		.update(readFileSync(indexPath))
		.digest("hex");
	if (actualIndexSha256 !== manifest.indexSha256) {
		throw new Error(
			`index.html SHA-256 mismatch: expected ${manifest.indexSha256} from ${BUNDLE_MANIFEST_FILENAME}, got ${actualIndexSha256}`,
		);
	}

	if (releaseTag !== undefined) {
		const validatedTag = validateReleaseTag(releaseTag);
		if (manifest.releaseTag !== validatedTag) {
			throw new Error(
				`Release tag mismatch: --release-tag "${validatedTag}" does not match bundle-manifest.json releaseTag "${manifest.releaseTag}"`,
			);
		}
	}

	const resolvedOverrides = resolveBridgeOverrides(options);
	const capacitorConfig = buildCapacitorConfigForPlatform(
		platform,
		resolvedOverrides,
	);
	const resolvedStageDir = resolve(stageDir);

	const platformDetails =
		platform === "android"
			? {
					capacitorPackages: [
						"@capacitor/core@6",
						"@capacitor/cli@6",
						"@capacitor/android@6",
						"@capacitor/app@6",
						"@capacitor/assets@3",
					],
					deepLink: {
						scheme: resolvedOverrides.oauthScheme,
						host: "auth",
						pathPrefix: "/callback",
						url: resolvedOverrides.oauthCallbackUrl,
						manifestRelativePath: "android/app/src/main/AndroidManifest.xml",
					},
				}
			: {
					capacitorPackages: [
						"@capacitor/core@6",
						"@capacitor/cli@6",
						"@capacitor/ios@6",
						"@capacitor/app@6",
						"@capacitor/assets@3",
					],
					deepLink: {
						scheme: resolvedOverrides.oauthScheme,
						url: resolvedOverrides.oauthCallbackUrl,
						infoPlistRelativePath: "ios/App/App/Info.plist",
						CFBundleURLSchemes: [resolvedOverrides.oauthScheme],
					},
				};

	const nativePlugins = resolvedOverrides.voiceEnabled
		? platform === "android"
			? [
					{
						name: "NaiaVoiceAudio",
						platform: "android",
						sourceRelativePath: ANDROID_VOICE_PLUGIN_SRC_REL,
						destRelativePath: ANDROID_VOICE_PLUGIN_DEST_REL,
					},
				]
			: [
					{
						name: "NaiaVoiceAudio",
						platform: "ios",
						sourceRelativePath: IOS_VOICE_PLUGIN_SRC_REL,
						destRelativePath: IOS_VOICE_PLUGIN_DEST_REL,
					},
				]
		: [];

	const lanBridgePlugin =
		platform === "android"
			? {
					name: "NaiaLanBridge",
					platform: "android",
					sourceRelativePath: ANDROID_LAN_PLUGIN_SRC_REL,
					destRelativePath: ANDROID_LAN_PLUGIN_DEST_REL,
				}
			: {
					name: "NaiaLanBridge",
					platform: "ios",
					sourceRelativePath: IOS_LAN_PLUGIN_SRC_REL,
					destRelativePath: IOS_LAN_PLUGIN_DEST_REL,
				};

	const extBridgePlugin =
		platform === "android"
			? {
					name: "NaiaExtBridge",
					platform: "android",
					sourceRelativePath: ANDROID_EXT_BRIDGE_PLUGIN_SRC_REL,
					destRelativePath: ANDROID_EXT_BRIDGE_PLUGIN_DEST_REL,
				}
			: {
					name: "NaiaExtBridge",
					platform: "ios",
					sourceRelativePath: IOS_EXT_BRIDGE_PLUGIN_SRC_REL,
					destRelativePath: IOS_EXT_BRIDGE_PLUGIN_DEST_REL,
				};

	const extShareFileProvider =
		platform === "android"
			? {
					name: "NaiaExtShareFileProvider",
					platform: "android",
					sourceRelativePath: ANDROID_EXT_SHARE_PROVIDER_SRC_REL,
					destRelativePath: ANDROID_EXT_SHARE_PROVIDER_DEST_REL,
				}
			: null;

	const extBridgeNativeTest =
		platform === "android"
			? {
					name: "NaiaExtBridgeDraftStoreTest",
					platform: "android",
					sourceRelativePath: ANDROID_EXT_BRIDGE_TEST_SRC_REL,
					destRelativePath: ANDROID_EXT_BRIDGE_TEST_DEST_REL,
				}
			: {
					name: "NaiaExtBridgePluginTests",
					platform: "ios",
					sourceRelativePath: IOS_EXT_BRIDGE_TEST_SRC_REL,
					destRelativePath: IOS_EXT_BRIDGE_TEST_DEST_REL,
				};

	return {
		platform,
		instance,
		releaseTag: manifest.releaseTag,
		distDir: resolvedDistDir,
		stageDir: resolvedStageDir,
		manifest,
		capacitorConfig,
		bridgeConfig: {
			appId: resolvedOverrides.appId,
			appName: resolvedOverrides.appName,
			oauthCallbackUrl: resolvedOverrides.oauthCallbackUrl,
			allowNavigationHosts: resolvedOverrides.allowNavigationHosts,
			voiceEnabled: resolvedOverrides.voiceEnabled,
			screenProtection: {
				flagSecureAndroid: resolvedOverrides.flagSecureAndroid,
			},
		},
		nativePlugins,
		lanBridgePlugin,
		extBridgePlugin,
		extShareFileProvider,
		extBridgeNativeTest,
		...platformDetails,
		preservesShellPackageJson: true,
	};
}

export function stageCapacitorApp(options) {
	const plan = createCapacitorStagingPlan(options);
	if (options?.planOnly) {
		return { applied: false, plan };
	}

	mkdirSync(plan.stageDir, { recursive: true });
	cpSync(plan.distDir, join(plan.stageDir, "dist-web"), {
		recursive: true,
		force: true,
	});
	writeFileSync(
		join(plan.stageDir, "capacitor.config.json"),
		`${JSON.stringify(plan.capacitorConfig, null, 2)}\n`,
		"utf8",
	);

	if (!plan.bridgeConfig.voiceEnabled || plan.nativePlugins.length === 0) {
		for (const rel of [
			ANDROID_VOICE_PLUGIN_DEST_REL,
			IOS_VOICE_PLUGIN_DEST_REL,
		]) {
			rmSync(join(plan.stageDir, rel), { force: true });
		}
	} else {
		for (const plugin of plan.nativePlugins) {
			const sourcePath = join(REPO_ROOT, plugin.sourceRelativePath);
			if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
				throw new Error(
					`Missing native plugin template for ${plugin.name}: ${plugin.sourceRelativePath}`,
				);
			}
			const destPath = join(plan.stageDir, plugin.destRelativePath);
			mkdirSync(dirname(destPath), { recursive: true });
			cpSync(sourcePath, destPath, { force: true });
		}
	}

	if (plan.lanBridgePlugin) {
		const lanSourcePath = join(
			REPO_ROOT,
			plan.lanBridgePlugin.sourceRelativePath,
		);
		if (!existsSync(lanSourcePath) || !statSync(lanSourcePath).isFile()) {
			throw new Error(
				`Missing native plugin template for ${plan.lanBridgePlugin.name}: ${plan.lanBridgePlugin.sourceRelativePath}`,
			);
		}
		const lanDestPath = join(
			plan.stageDir,
			plan.lanBridgePlugin.destRelativePath,
		);
		mkdirSync(dirname(lanDestPath), { recursive: true });
		cpSync(lanSourcePath, lanDestPath, { force: true });
	}

	if (plan.extBridgePlugin) {
		const extSourcePath = join(
			REPO_ROOT,
			plan.extBridgePlugin.sourceRelativePath,
		);
		if (!existsSync(extSourcePath) || !statSync(extSourcePath).isFile()) {
			throw new Error(
				`Missing native plugin template for ${plan.extBridgePlugin.name}: ${plan.extBridgePlugin.sourceRelativePath}`,
			);
		}
		const extDestPath = join(
			plan.stageDir,
			plan.extBridgePlugin.destRelativePath,
		);
		mkdirSync(dirname(extDestPath), { recursive: true });
		cpSync(extSourcePath, extDestPath, { force: true });
	}

	if (plan.extShareFileProvider) {
		const providerSourcePath = join(
			REPO_ROOT,
			plan.extShareFileProvider.sourceRelativePath,
		);
		if (
			!existsSync(providerSourcePath) ||
			!statSync(providerSourcePath).isFile()
		) {
			throw new Error(
				`Missing native file provider template for ${plan.extShareFileProvider.name}: ${plan.extShareFileProvider.sourceRelativePath}`,
			);
		}
		const providerDestPath = join(
			plan.stageDir,
			plan.extShareFileProvider.destRelativePath,
		);
		mkdirSync(dirname(providerDestPath), { recursive: true });
		cpSync(providerSourcePath, providerDestPath, { force: true });
	}

	if (plan.extBridgeNativeTest) {
		const testSourcePath = join(
			REPO_ROOT,
			plan.extBridgeNativeTest.sourceRelativePath,
		);
		if (!existsSync(testSourcePath) || !statSync(testSourcePath).isFile()) {
			throw new Error(
				`Missing native test template for ${plan.extBridgeNativeTest.name}: ${plan.extBridgeNativeTest.sourceRelativePath}`,
			);
		}
		const testDestPath = join(
			plan.stageDir,
			plan.extBridgeNativeTest.destRelativePath,
		);
		mkdirSync(dirname(testDestPath), { recursive: true });
		cpSync(testSourcePath, testDestPath, { force: true });
	}

	if (plan.platform === "android") {
		for (const staleKtRel of ANDROID_STALE_KT_PLUGIN_DEST_RELS) {
			rmSync(join(plan.stageDir, staleKtRel), { force: true });
		}
		const androidManifestPath = join(
			plan.stageDir,
			plan.deepLink.manifestRelativePath,
		);
		if (existsSync(androidManifestPath)) {
			let updated = patchAndroidManifestOAuth(
				readFileSync(androidManifestPath, "utf8"),
				plan.bridgeConfig,
			);
			updated = patchAndroidManifestFileProvider(updated);
			writeFileSync(androidManifestPath, updated, "utf8");
		}
		const androidAppBuildGradlePath = join(
			plan.stageDir,
			"android/app/build.gradle",
		);
		if (existsSync(androidAppBuildGradlePath)) {
			const updatedGradle = patchAndroidAppBuildGradle(
				readFileSync(androidAppBuildGradlePath, "utf8"),
			);
			writeFileSync(androidAppBuildGradlePath, updatedGradle, "utf8");
		}
		const filePathsXmlPath = join(
			plan.stageDir,
			ANDROID_EXT_FILE_PATHS_XML_REL,
		);
		mkdirSync(dirname(filePathsXmlPath), { recursive: true });
		const existingFilePaths = existsSync(filePathsXmlPath)
			? readFileSync(filePathsXmlPath, "utf8")
			: "";
		const updatedFilePaths = patchAndroidFilePathsXml(existingFilePaths);
		writeFileSync(filePathsXmlPath, updatedFilePaths, "utf8");
		const mainActivityPath = findAndroidMainActivityPath(
			plan.stageDir,
			plan.bridgeConfig.appId,
		);
		if (mainActivityPath) {
			const updatedMainActivity = patchAndroidMainActivityPlugins(
				readFileSync(mainActivityPath, "utf8"),
				{
					isKotlin: mainActivityPath.endsWith(".kt"),
					includeLanPlugin: true,
					includeExtBridgePlugin: true,
					includeVoicePlugin: plan.bridgeConfig.voiceEnabled,
				},
			);
			writeFileSync(mainActivityPath, updatedMainActivity, "utf8");
		}
	} else {
		const iosBridgeVcPath = join(
			plan.stageDir,
			IOS_BRIDGE_VIEW_CONTROLLER_DEST_REL,
		);
		mkdirSync(dirname(iosBridgeVcPath), { recursive: true });
		writeFileSync(
			iosBridgeVcPath,
			renderIosBridgeViewControllerSwift({
				includeLanPlugin: true,
				includeExtBridgePlugin: true,
				includeVoicePlugin: plan.bridgeConfig.voiceEnabled,
			}),
			"utf8",
		);
		const iosStoryboardPath = join(plan.stageDir, IOS_MAIN_STORYBOARD_REL);
		if (existsSync(iosStoryboardPath)) {
			const updatedStoryboard = patchIosMainStoryboard(
				readFileSync(iosStoryboardPath, "utf8"),
			);
			writeFileSync(iosStoryboardPath, updatedStoryboard, "utf8");
		}
		const iosPlistPath = join(
			plan.stageDir,
			plan.deepLink.infoPlistRelativePath,
		);
		if (existsSync(iosPlistPath)) {
			const updated = patchIosInfoPlistOAuth(
				readFileSync(iosPlistPath, "utf8"),
				plan.bridgeConfig,
			);
			writeFileSync(iosPlistPath, updated, "utf8");
		}
		const iosPbxprojPath = join(
			plan.stageDir,
			"ios/App/App.xcodeproj/project.pbxproj",
		);
		if (existsSync(iosPbxprojPath)) {
			const updatedPbxproj = patchIosXcodePbxproj(
				readFileSync(iosPbxprojPath, "utf8"),
				{
					includeLanPlugin: true,
					includeExtBridgePlugin: true,
					includeVoicePlugin: plan.bridgeConfig.voiceEnabled,
				},
			);
			writeFileSync(iosPbxprojPath, updatedPbxproj, "utf8");
		}
	}

	return { applied: true, plan };
}

export function parseCliArgs(argv) {
	const parsed = { planOnly: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--plan-only") {
			parsed.planOnly = true;
			continue;
		}
		if (!arg.startsWith("--")) {
			throw new Error(`Unexpected positional argument: ${arg}`);
		}
		const key = arg.slice(2);
		const value = argv[i + 1];
		if (value === undefined || value.startsWith("--")) {
			throw new Error(`Missing value for option --${key}`);
		}
		i += 1;
		switch (key) {
			case "platform":
				parsed.platform = value;
				break;
			case "dist-dir":
				parsed.distDir = value;
				break;
			case "stage-dir":
				parsed.stageDir = value;
				break;
			case "release-tag":
				parsed.releaseTag = value;
				break;
			case "instance":
				parsed.instance = value;
				break;
			case "app-id":
				parsed.appId = value;
				break;
			case "app-name":
				parsed.appName = value;
				break;
			case "oauth-callback-url":
				parsed.oauthCallbackUrl = value;
				break;
			case "allow-navigation":
				parsed.allowNavigationHosts = value
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
				break;
			case "voice-enabled":
				parsed.voiceEnabled = parseBooleanOption(value, "voice-enabled");
				break;
			case "flag-secure-android":
				parsed.flagSecureAndroid = parseBooleanOption(
					value,
					"flag-secure-android",
				);
				break;
			default:
				throw new Error(`Unknown option: --${key}`);
		}
	}
	return parsed;
}

const isCliEntry =
	typeof process.argv[1] === "string" &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isCliEntry) {
	try {
		const options = parseCliArgs(process.argv.slice(2));
		const result = stageCapacitorApp(options);
		console.log(JSON.stringify(result, null, 2));
	} catch (error) {
		console.error(
			`[stage-capacitor-app] ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
