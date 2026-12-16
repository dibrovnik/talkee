import { execFileSync } from "node:child_process";

/**
 * Shared Rust target-triple + sidecar naming helpers.
 *
 * Tauri resolves `externalBin` entries as
 * `binaries/<name>-<target-triple>` plus `.exe` on Windows, so every script
 * that stages sidecars must agree on both pieces.
 */
export function exeSuffixForTriple(triple) {
  return triple.includes("windows") ? ".exe" : "";
}

export function sidecarFileName(name, triple) {
  return `${name}-${triple}${exeSuffixForTriple(triple)}`;
}

export function defaultTripleForPlatform(platform = process.platform) {
  if (platform === "win32") return "x86_64-pc-windows-msvc";
  if (platform === "darwin" && process.arch === "x64") return "x86_64-apple-darwin";
  return "aarch64-apple-darwin";
}

export function detectHostTriple(env = process.env) {
  try {
    return execFileSync("rustc", ["--print", "host-tuple"], {
      encoding: "utf8",
      env,
    }).trim();
  } catch {
    try {
      const versionOutput = execFileSync("rustc", ["-Vv"], { encoding: "utf8", env });
      const hostLine = versionOutput.split("\n").find((line) => line.startsWith("host:"));
      if (hostLine) return hostLine.replace("host:", "").trim();
    } catch {
      // Fall through to the platform default below.
    }
  }
  return defaultTripleForPlatform();
}

/**
 * Resolve the target triple from the first matching env override, then the
 * Rust host, then the platform default.
 */
export function resolveTargetTriple(envNames = [], env = process.env) {
  for (const name of envNames) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return detectHostTriple(env);
}
