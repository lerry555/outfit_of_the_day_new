"use strict";

// Create a NEW test app. Do not run the product Android build or copy its resources.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stylist-local-"));
const out = file => path.join(temp, file);
const write = (file, content) => {
  fs.mkdirSync(path.dirname(out(file)), {recursive: true});
  fs.writeFileSync(out(file), content);
};
function flutter(...args) {
  const run = spawnSync("flutter", ["--no-version-check", ...args], {
    cwd: temp, shell: process.platform === "win32", stdio: ["ignore", "inherit", "inherit"],
    env: {...process.env, FLUTTER_SUPPRESS_ANALYTICS: "true"},
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, "Flutter prerequisite failed");
}
flutter("create", "--platforms=android", "--empty", "--no-pub", "--org", "dev.ootd.synthetic",
  "--project-name", "stylist_local", ".");
const rootGradle = "android/build.gradle.kts";
// Match the real application's JVM compatibility; only the isolated debug shell is changed.
write(rootGradle, "import org.jetbrains.kotlin.gradle.tasks.KotlinCompile\n\n" +
  fs.readFileSync(out(rootGradle), "utf8") + '\nsubprojects {\n' +
  '  tasks.withType<KotlinCompile>().configureEach {\n' +
  '    val target = if (project.name == "receive_sharing_intent") "1.8" else "11"\n' +
  '    kotlinOptions { jvmTarget = target }\n' +
  '  }\n}\n');
const app = "android/app/";
const gradle = app + "build.gradle.kts";
const source = fs.readFileSync(out(gradle), "utf8");
assert.match(source, /applicationId = "dev\.ootd\.synthetic\.stylist_local"/);
assert.doesNotMatch(source, /google-services/);
assert.ok(!fs.existsSync(out(app + "google-services.json")));
assert.match(source, /minSdk = flutter.minSdkVersion/);
write(gradle, source.replace("minSdk = flutter.minSdkVersion", "minSdk = 23")
  .replace("ndkVersion = flutter.ndkVersion", 'ndkVersion = "27.0.12077973"') +
  '\nandroidComponents {\n    beforeVariants(selector().all()) { variant ->\n' +
  '        if (variant.buildType != "debug") variant.enable = false\n    }\n}\n');
write(app + "src/main/kotlin/dev/ootd/synthetic/stylist_local/MainActivity.kt", `package dev.ootd.synthetic.stylist_local

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import dev.flutter.plugins.integration_test.IntegrationTestPlugin

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        // No native Firebase plugins. FlutterFire ends at the Dart test messenger.
        flutterEngine.plugins.add(IntegrationTestPlugin())
    }
}
`);
write(app + "src/debug/AndroidManifest.xml", `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:networkSecurityConfig="@xml/local_only">
    <provider android:name="com.google.firebase.provider.FirebaseInitProvider" tools:node="remove"/>
    <provider android:name="io.flutter.plugins.firebase.messaging.FlutterFirebaseMessagingInitProvider" tools:node="remove"/>
    <meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false"/>
  </application>
</manifest>
`);
write(app + "src/debug/res/xml/local_only.xml", `<network-security-config>
  <base-config cleartextTrafficPermitted="false"/>
  <domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain></domain-config>
</network-security-config>
`);
write("pubspec.yaml", `name: stylist_local
publish_to: none
version: 0.1.0+1
environment:
  sdk: ">=3.8.0 <4.0.0"
dependencies:
  flutter:
    sdk: flutter
  outfitofTheDay:
    path: ${JSON.stringify(root)}
dev_dependencies:
  firebase_auth: ^4.20.0
  firebase_core: ^2.32.0
  flutter_test:
    sdk: flutter
  integration_test:
    sdk: flutter
  flutter_lints: ^6.0.0
flutter:
  uses-material-design: true
`);
for (const file of ["test/support/stylist_compact_ab.dart", "test/support/stylist_android_local.dart",
  "test/stylist_entry_flow_test.dart"]) write(file, fs.readFileSync(path.join(root, file)));
write("integration_test/stylist_test.dart", `import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:integration_test/integration_test.dart';
import '../test/support/stylist_android_local.dart' as offline;

// A dedicated test isolate. Only the literal loopback client may use HTTP.
class _BlockHttp extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) =>
      throw StateError('Unexpected network request');
}

void main() {
  if (!kDebugMode) throw UnsupportedError('Debug only');
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = _BlockHttp();
  offline.main();
}
`);
flutter("pub", "get", "--offline");
console.log(temp);
