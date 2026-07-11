import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { generateActivateScript } from "./activate";

describe("generateActivateScript", () => {
  // Isolate the trust store (lives under $XDG_CONFIG_HOME/samecmd) so these tests
  // never read or write the developer's real trust file.
  let trustHome: string;
  let prevXdg: string | undefined;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    prevXdg = Bun.env["XDG_CONFIG_HOME"];
    trustHome = await mkdtemp(resolve(tmpdir(), "samecmd-trust-"));
    Bun.env["XDG_CONFIG_HOME"] = trustHome;
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(trustHome, { recursive: true, force: true });
  });

  test("unregister loop does not rely on bare-parameter word splitting", async () => {
    process.chdir(resolve(originalCwd, "examples/go-project"));
    const script = await generateActivateScript();

    // A bare `for cmd in $_SAMECMD_ACTIVE` only word-splits in bash — zsh treats
    // the whole space-joined list as a single argument and never unregisters
    // anything. The fix must route the expansion through something that splits
    // identically in both shells (e.g. command substitution).
    expect(script).not.toMatch(/for cmd in \$_SAMECMD_ACTIVE;/);
    expect(script).toContain("for cmd in $(printf '%s' \"$_SAMECMD_ACTIVE\")");
  });

  for (const shell of ["bash", "zsh"] as const) {
    test(`${shell}: functions from a previous project are actually unregistered after cd`, async () => {
      process.chdir(resolve(originalCwd, "examples/go-project"));
      const goScript = await generateActivateScript();

      process.chdir(resolve(originalCwd, "examples/make-project"));
      const makeScript = await generateActivateScript();

      // go-project defines commands make-project does not (per stacks.ts's Go
      // entry): gen, e2e, bench, clean, start, typecheck, check. If unregistration
      // is broken, these leak as shell functions after activating make-project.
      const leaked = ["gen", "e2e", "bench", "clean", "start", "typecheck", "check"];
      const retained = ["dev", "build", "test"];

      // `type`'s wording differs between bash ("is a function") and zsh ("is a
      // shell function from zsh"), and "not found" differs in phrasing too — so
      // probe each name into its own delimited block and just check for the
      // presence/absence of the word "function" and "not found" per block,
      // rather than matching a shell-specific message.
      const probe = [...leaked, ...retained]
        .map((name) => `echo "===${name}==="\ntype ${name} 2>&1`)
        .join("\n");
      const combined = `${goScript}\n${makeScript}\n${probe}\n`;

      const proc = Bun.spawn([shell, "-c", combined], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(exitCode).toBe(0);

      const combinedOutput = `${stdout}${stderr}`;
      const blockFor = (name: string): string => {
        const start = combinedOutput.indexOf(`===${name}===`);
        expect(start).toBeGreaterThanOrEqual(0);
        const end = combinedOutput.indexOf("===", start + name.length + 6);
        return combinedOutput.slice(start, end === -1 ? undefined : end);
      };

      for (const name of leaked) {
        const block = blockFor(name);
        expect(block).toContain("not found");
        expect(block).not.toContain("function");
      }
      for (const name of retained) {
        expect(blockFor(name)).toContain("function");
      }
    });
  }
});
