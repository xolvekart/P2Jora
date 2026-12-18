#!/usr/bin/env node
// P2Jora Android APK build — no Gradle.
//   Go LAN core --gomobile bind--> mobilecore.aar (arm64/arm/amd64 .so)
//   Java shell + aar classes --javac + d8--> classes.dex
//   manifest + res --aapt2--> base.apk, add dex + .so, zipalign, sign.
//
// Toolchain lives in ./tools (JDK 17, Android SDK 34, NDK r26d, gomobile),
// downloaded once; see README. Output: ./P2Jora.apk (debug-signed).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const tools = join(root, "tools");
const sdk = join(tools, "android-sdk");
const bt = join(sdk, "build-tools", "34.0.0");
const androidJar = join(sdk, "platforms", "android-34", "android.jar");
const work = join(root, "build-work");
const env = {
  ...process.env,
  JAVA_HOME: join(tools, "jdk"),
  ANDROID_HOME: sdk,
  ANDROID_NDK_HOME: join(sdk, "ndk", "26.3.11579264"),
  GOPATH: join(tools, "gopath"),
  GOCACHE: join(root, "..", "desktop", "native", "tools", "gocache"),
  GOTMPDIR: join(tools, "gotmp"),
  PATH: [
    join(tools, "jdk", "bin"),
    join(root, "..", "desktop", "native", "tools", "go", "bin"),
    join(tools, "gopath", "bin"),
    process.env.PATH,
  ].join(":"),
};
const run = (cmd, args, cwd = root) => {
  console.log("+", cmd, args.join(" "));
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
};

// 0. Fresh UI copy from the app (single source of truth)
cpSync(join(root, "..", "app", "index.html"), join(root, "gocore", "index.html"));
console.log("gocore/index.html copied from ../app");

mkdirSync(env.GOTMPDIR, { recursive: true });
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// 1. Go core -> AAR
run("gomobile", [
  "bind", "-ldflags=-s -w", "-target=android/arm64,android/arm,android/amd64",
  "-androidapi", "24", "-o", join(root, "mobilecore.aar"), ".",
], join(root, "gocore"));

// 2. Unpack AAR (classes.jar + jni/<abi>/libgojni.so)
run("unzip", ["-q", "-o", join(root, "mobilecore.aar"), "-d", join(work, "aar")]);

// 3. Compile Java shell against android.jar + gomobile classes
mkdirSync(join(work, "classes"), { recursive: true });
run(join(tools, "jdk", "bin", "javac"), [
  "-source", "8", "-target", "8", "-nowarn", "-encoding", "UTF-8",
  "-cp", `${androidJar}:${join(work, "aar", "classes.jar")}`,
  "-d", join(work, "classes"),
  join(root, "android", "src", "com", "xolvekart", "p2jora", "MainActivity.java"),
]);

// 4. Dex (app classes + gomobile Java classes)
mkdirSync(join(work, "dex"), { recursive: true });
run(join(bt, "d8"), [
  "--min-api", "24", "--lib", androidJar,
  "--output", join(work, "dex"),
  join(work, "classes", "com", "xolvekart", "p2jora", "MainActivity.class"),
  join(work, "classes", "com", "xolvekart", "p2jora", "MainActivity$Bridge.class"),
  join(work, "classes", "com", "xolvekart", "p2jora", "MainActivity$1.class"),
  join(work, "classes", "com", "xolvekart", "p2jora", "MainActivity$2.class"),
  join(work, "aar", "classes.jar"),
]);

// 5. Resources + manifest -> base APK
run(join(bt, "aapt2"), [
  "compile", "--dir", join(root, "android", "res"),
  "-o", join(work, "res.zip"),
]);
run(join(bt, "aapt2"), [
  "link", "-o", join(work, "base.apk"),
  "-I", androidJar,
  "--manifest", join(root, "android", "AndroidManifest.xml"),
  "--min-sdk-version", "24", "--target-sdk-version", "34",
  "--version-code", "1", "--version-name", "1.0",
  join(work, "res.zip"),
]);

// 6. Add dex + native libs (stored, page-aligned by zipalign -p)
cpSync(join(work, "base.apk"), join(work, "unsigned.apk"));
run("zip", ["-q", "-j", join(work, "unsigned.apk"),
  join(work, "dex", "classes.dex")]);
for (const abi of ["arm64-v8a", "armeabi-v7a", "x86_64"]) {
  const so = join(work, "aar", "jni", abi, "libgojni.so");
  if (!existsSync(so)) throw new Error("missing " + so);
  mkdirSync(join(work, "lib", abi), { recursive: true });
  cpSync(so, join(work, "lib", abi, "libgojni.so"));
}
run("zip", ["-q", "-0", "-r", join(work, "unsigned.apk"), "lib"], work);

// 7. Align + debug sign (release signing later; debug installs fine)
run(join(bt, "zipalign"), ["-p", "-f", "4",
  join(work, "unsigned.apk"), join(work, "aligned.apk")]);
const keystore = join(tools, "debug.keystore");
if (!existsSync(keystore)) {
  run(join(tools, "jdk", "bin", "keytool"), [
    "-genkeypair", "-keystore", keystore, "-storepass", "android",
    "-keypass", "android", "-alias", "androiddebugkey",
    "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
    "-dname", "CN=Android Debug,O=XolveKart,C=BD",
  ]);
}
run(join(bt, "apksigner"), [
  "sign", "--ks", keystore, "--ks-pass", "pass:android",
  "--key-pass", "pass:android",
  "--out", join(root, "P2Jora.apk"), join(work, "aligned.apk"),
]);
run(join(bt, "apksigner"), ["verify", "--verbose", join(root, "P2Jora.apk")]);
console.log("P2Jora.apk", statSync(join(root, "P2Jora.apk")).size, "bytes");
