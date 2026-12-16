import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LOGS_SCRIPT = fileURLToPath(new URL("./logs.mjs", import.meta.url));

test("CLI clear deletes only the four log files in isolated LOG_DIR", async () => {
  const dir = mkdtempSync(join(tmpdir(), "talkee-log-clear-"));
  try {
    for (const suffix of ["", ".1", ".2", ".3", ".neighbor"])
      writeFileSync(join(dir, `talkee.log${suffix}`), "keep");
    const child = Bun.spawn(["bun", LOGS_SCRIPT, "--clear"], {
      env: { ...process.env, TALKEE_LOG_DIR: dir },
    });
    expect(await child.exited).toBe(0);
    for (const suffix of ["", ".1", ".2", ".3"])
      expect(existsSync(join(dir, `talkee.log${suffix}`))).toBe(false);
    expect(existsSync(join(dir, "talkee.log.neighbor"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI tail follows the new active file after rotation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "talkee-log-follow-"));
  const path = join(dir, "talkee.log");
  writeFileSync(path, "before-rotation\n");
  const child = Bun.spawn(["bun", LOGS_SCRIPT], {
    env: { ...process.env, TALKEE_LOG_DIR: dir },
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = child.stdout.getReader();
  let output = "";
  const readUntil = async (needle) => {
    while (!output.includes(needle)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("tail exited before new record");
      output += new TextDecoder().decode(chunk.value);
    }
  };
  let timer;
  try {
    await readUntil("before-rotation");
    renameSync(path, `${path}.1`);
    writeFileSync(path, "after-rotation\n");
    await Promise.race([
      readUntil("after-rotation"),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("tail did not follow replacement")), 6000);
      }),
    ]);
    expect(output).toContain("after-rotation");
  } finally {
    clearTimeout(timer);
    child.kill();
    await child.exited;
    await reader.cancel();
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
