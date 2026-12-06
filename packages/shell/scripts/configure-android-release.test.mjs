import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureAndroidProject,
  patchAndroidManifestOAuth,
  patchAppBuildGradle,
  patchVariablesGradle,
} from "./configure-android-release.mjs";

const SAMPLE_VARS = `ext {
    minSdkVersion = 22
    compileSdkVersion = 34
    targetSdkVersion = 34
}`;

const SAMPLE_APP_GRADLE = `android {
    defaultConfig {
        applicationId "land.naia.app"
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}`;

const SAMPLE_MANIFEST = `<manifest>
    <application>
        <activity android:name=".MainActivity">
        </activity>
    </application>
</manifest>`;

test("patchVariablesGradle bumps compileSdkVersion and targetSdkVersion to 36", () => {
  const out = patchVariablesGradle(SAMPLE_VARS, { compileSdk: 36, targetSdk: 36 });
  assert.match(out, /compileSdkVersion = 36/);
  assert.match(out, /targetSdkVersion = 36/);
});

test("patchAppBuildGradle injects versionCode, versionName, and env-driven release signing", () => {
  const out = patchAppBuildGradle(SAMPLE_APP_GRADLE, { versionCode: 27, versionName: "0.2.6" });
  assert.match(out, /versionCode 27/);
  assert.match(out, /versionName "0\.2\.6"/);
  assert.match(out, /signingConfigs/);
  assert.match(out, /ANDROID_KEYSTORE_PATH/);
  assert.match(out, /signingConfig signingConfigs\.release/);
});

test("patchAndroidManifestOAuth registers deep-link idempotently", () => {
  const once = patchAndroidManifestOAuth(SAMPLE_MANIFEST);
  assert.match(once, /android:scheme="land\.naia\.app"/);
  const twice = patchAndroidManifestOAuth(once);
  assert.equal(once, twice);
});

test("configureAndroidProject patches full Capacitor android tree end-to-end", () => {
  const dir = mkdtempSync(join(tmpdir(), "naia-android-cfg-"));
  try {
    mkdirSync(join(dir, "app", "src", "main"), { recursive: true });
    writeFileSync(join(dir, "variables.gradle"), SAMPLE_VARS);
    writeFileSync(join(dir, "app", "build.gradle"), SAMPLE_APP_GRADLE);
    writeFileSync(join(dir, "app", "src", "main", "AndroidManifest.xml"), SAMPLE_MANIFEST);

    configureAndroidProject(dir, { versionCode: 42, versionName: "0.2.7", compileSdk: 36, targetSdk: 36 });

    assert.match(readFileSync(join(dir, "variables.gradle"), "utf8"), /targetSdkVersion = 36/);
    assert.match(readFileSync(join(dir, "app", "build.gradle"), "utf8"), /versionCode 42/);
    assert.match(readFileSync(join(dir, "app", "src", "main", "AndroidManifest.xml"), "utf8"), /land\.naia\.app/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
