#!/usr/bin/env node
/**
 * Configure a generated Capacitor Android project for Google Play Store release compliance:
 * - Bumps compileSdkVersion & targetSdkVersion to API 36 (Android 16 — Google Play 2026 requirement)
 * - Injects explicit monotonic versionCode and versionName
 * - Adds env-driven signingConfigs.release (ANDROID_KEYSTORE_PATH / PASSWORD / KEY_ALIAS / KEY_PASSWORD)
 * - Registers the land.naia.app://auth/callback OAuth deep-link intent filter if absent
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function patchVariablesGradle(content, { compileSdk = 36, targetSdk = 36 } = {}) {
  let out = content;
  out = out.replace(/compileSdkVersion\s*=\s*\d+/, `compileSdkVersion = ${compileSdk}`);
  out = out.replace(/targetSdkVersion\s*=\s*\d+/, `targetSdkVersion = ${targetSdk}`);
  return out;
}

export function patchAppBuildGradle(content, { versionCode, versionName, enableReleaseSigning = true }) {
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error(`versionCode must be a positive integer, got: ${versionCode}`);
  }
  if (!versionName || typeof versionName !== "string") {
    throw new Error(`versionName must be a non-empty string, got: ${versionName}`);
  }

  let out = content;
  out = out.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  out = out.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

  if (enableReleaseSigning && !out.includes("signingConfigs")) {
    const signingBlock = `    signingConfigs {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {`;
    out = out.replace(/buildTypes\s*\{/, signingBlock);
    out = out.replace(
      /(release\s*\{[\s\S]*?minifyEnabled\s+(?:true|false))/,
      `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) {\n                signingConfig signingConfigs.release\n            }`,
    );
  }
  return out;
}

export function patchAndroidManifestOAuth(xml) {
  if (xml.includes("land.naia.app")) return xml;
  const intent = [
    "            <intent-filter>",
    '                <action android:name="android.intent.action.VIEW" />',
    '                <category android:name="android.intent.category.DEFAULT" />',
    '                <category android:name="android.intent.category.BROWSABLE" />',
    '                <data android:scheme="land.naia.app" android:host="auth" android:pathPrefix="/callback" />',
    "            </intent-filter>",
    "        </activity>",
  ].join("\n");
  return xml.replace("</activity>", intent);
}

export function configureAndroidProject(androidDir, options) {
  const varsPath = join(androidDir, "variables.gradle");
  const appGradlePath = join(androidDir, "app", "build.gradle");
  const manifestPath = join(androidDir, "app", "src", "main", "AndroidManifest.xml");

  const varsNext = patchVariablesGradle(readFileSync(varsPath, "utf8"), options);
  writeFileSync(varsPath, varsNext, "utf8");

  const appGradleNext = patchAppBuildGradle(readFileSync(appGradlePath, "utf8"), options);
  writeFileSync(appGradlePath, appGradleNext, "utf8");

  const manifestNext = patchAndroidManifestOAuth(readFileSync(manifestPath, "utf8"));
  writeFileSync(manifestPath, manifestNext, "utf8");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const androidDir = process.argv[2];
  const versionCode = Number.parseInt(process.env.NAIA_ANDROID_VERSION_CODE || "1", 10);
  const versionName = process.env.NAIA_ANDROID_VERSION_NAME || "0.2.6";
  const compileSdk = Number.parseInt(process.env.NAIA_ANDROID_COMPILE_SDK || "36", 10);
  const targetSdk = Number.parseInt(process.env.NAIA_ANDROID_TARGET_SDK || "36", 10);
  if (!androidDir) {
    console.error("Usage: node configure-android-release.mjs <capacitor-android-dir>");
    process.exit(1);
  }
  configureAndroidProject(androidDir, { versionCode, versionName, compileSdk, targetSdk });
  console.log(
    `[configure-android-release] Configured ${androidDir}: API=${targetSdk}, versionCode=${versionCode}, versionName=${versionName}`,
  );
}
