import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { resolve } from "node:path";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { generateInitScript, type ShellType } from "./init";

// A fake samecmd that logs each call, so we can see when the wrapper re-activates.
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(resolve(tmpdir(), "samecmd-init-"));
  const fake = resolve(dir, "samecmd");
  await Bun.write(
    fake,
    `#!/bin/sh\necho "$*" >> "${dir}/calls"\n[ "$1" = trust ] && exit 3\nexit 0\n`,
  );
  await chmod(fake, 0o755);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

async function callsAfter(shell: ShellType, commands: string): Promise<string[]> {
  await Bun.write(resolve(dir, "calls"), "");
  const script = `${generateInitScript(shell)}\necho -n > "${dir}/calls"\n${commands}\n`;
  const proc = Bun.spawn([shell, "-c", script], {
    env: { ...Bun.env, PATH: `${dir}:${Bun.env["PATH"]}` },
    stdout: "pipe",
    stderr: "pipe",
  });
  await proc.exited;
  return (await Bun.file(resolve(dir, "calls")).text()).split("\n").filter(Boolean);
}

for (const shell of ["zsh", "bash", "fish"] as const) {
  const activate = shell === "fish" ? "activate fish" : "activate";
  const lastStatus = shell === "fish" ? "$status" : "$?";
  describe.skipIf(!Bun.which(shell))(`${shell} reload wrapper`, () => {
    test("re-activates after a write, not after a read", async () => {
      expect(await callsAfter(shell, "samecmd config list_on_enter true")).toEqual([
        "config list_on_enter true",
        activate,
      ]);
      expect(await callsAfter(shell, "samecmd config; samecmd config enabled")).toEqual([
        "config",
        "config enabled",
      ]);
      expect(await callsAfter(shell, "samecmd ignore add; samecmd ignore list")).toEqual([
        "ignore add",
        activate,
        "ignore list",
      ]);
    });

    test("keeps the real command's exit status", async () => {
      const calls = await callsAfter(
        shell,
        `samecmd trust; echo "status=${lastStatus}" >> "${dir}/calls"`,
      );
      expect(calls).toEqual(["trust", activate, "status=3"]);
    });
  });
}
