import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

if (process.platform !== "win32") {
  console.error("build-release-windows must run on Windows (MSVC + WebView2 are required).");
  process.exit(1);
}

const targetCpu = process.env.TALKEE_TARGET_CPU || "native";
const existingRustflags = process.env.RUSTFLAGS ? `${process.env.RUSTFLAGS} ` : "";

const env = {
  ...process.env,
  TALKEE_STT_RELEASE: process.env.TALKEE_STT_RELEASE || "1",
  TALKEE_SKIP_BEFORE_BUILD: "1",
  TALKEE_TARGET_CPU: targetCpu,
  // RUSTFLAGS from the environment replaces .cargo/config.toml target
  // rustflags, so the static-CRT flag required by ct2rs must be repeated here.
  RUSTFLAGS: `${existingRustflags}-C target-feature=+crt-static -C target-cpu=${targetCpu}`,
};
delete env.MACOSX_DEPLOYMENT_TARGET;

function run(command, args) {
  execFileSync(command, args, {
    cwd: rootDir,
    env,
    stdio: "inherit",
  });
}

run("bun", ["run", "prepare:sidecars"]);
run("bun", ["run", "build"]);
run("bun", ["run", "tauri", "build", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis"]);

run("bun", ["scripts/report-bundle-size.mjs", "windows"]);

console.log(
  "Built Windows release bundle: src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/",
);
