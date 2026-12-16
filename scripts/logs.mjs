#!/usr/bin/env bun
/**
 * Cross-platform log tail/clear (replaces `tail -F ~/.talkee/talkee.log` and
 * `rm -f ...`, neither of which exists on stock Windows).
 *
 *   bun scripts/logs.mjs           tail -F the active log
 *   bun scripts/logs.mjs --clear   delete talkee.log and its .1-.3 rotations
 *
 * TALKEE_LOG_DIR overrides the log directory (used by tests); otherwise the
 * directory is `<home>/.talkee`, matching the Rust logger on both platforms.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function logDir(env = process.env) {
  return env.TALKEE_LOG_DIR?.trim() ? env.TALKEE_LOG_DIR.trim() : join(homedir(), ".talkee");
}

export function clearLogs(env = process.env) {
  const dir = logDir(env);
  for (const suffix of ["", ".1", ".2", ".3"]) {
    rmSync(join(dir, `talkee.log${suffix}`), { force: true });
  }
}

export function readRange(path, start, end) {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  if (buffer.length === 0) return "";
  const fd = readFileSync(path);
  return fd.subarray(start, Math.min(end, fd.length)).toString("utf8");
}

/** Emits whole appended chunks; follows rotation (size shrink resets). */
export async function tailLog(path, { stdout = process.stdout, intervalMs = 250 } = {}) {
  let offset = 0;
  const pump = () => {
    let data;
    try {
      data = readFileSync(path);
    } catch {
      offset = 0;
      return;
    }
    if (data.length < offset) {
      offset = 0;
    }
    if (data.length > offset) {
      stdout.write(data.subarray(offset).toString("utf8"));
      offset = data.length;
    }
  };
  pump();
  const timer = setInterval(pump, intervalMs);
  const stop = () => clearInterval(timer);
  process.on("SIGINT", () => {
    stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    stop();
    process.exit(0);
  });
  return stop;
}

async function main(argv) {
  // Tailing runs until the process is interrupted; keep the event loop alive
  // instead of returning (which would let the CLI exit immediately).
  const stayAlive = () => new Promise(() => {});
  if (argv.includes("--clear")) {
    clearLogs();
    return 0;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: bun scripts/logs.mjs [--clear]\n");
    return 0;
  }
  const path = join(logDir(), "talkee.log");
  if (!existsSync(path)) {
    process.stdout.write(`Waiting for log file at ${path} ...\n`);
  }
  await tailLog(path);
  await stayAlive();
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${error?.message ?? error}\n`);
      process.exit(1);
    },
  );
}
