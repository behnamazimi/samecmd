import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { buildInvocation, runCommand } from "./index";
import { createFakeExecutor } from "./executor.fake";
import { setWriter } from "../cli-ui";
import { distrustConfig, getTrustState, trustConfig } from "../config/trust";

describe("runCommand trust gating", () => {
  const originalCwd = process.cwd();
  const originalPrompt = globalThis.prompt;
  const exampleDir = resolve(originalCwd, "examples/with-config");
  const configPath = resolve(exampleDir, "samecmd.yml");

  let trustHome: string;
  let prevXdg: string | undefined;
  let restoreWriter: () => void;
  const fake = () => createFakeExecutor(0).executor;

  beforeEach(async () => {
    restoreWriter = setWriter({ writeStdout: () => {}, writeStderr: () => {} });
    prevXdg = Bun.env["XDG_CONFIG_HOME"];
    trustHome = await mkdtemp(resolve(tmpdir(), "samecmd-runner-trust-"));
    Bun.env["XDG_CONFIG_HOME"] = trustHome;
    process.chdir(exampleDir);
  });

  afterEach(async () => {
    restoreWriter();
    process.chdir(originalCwd);
    globalThis.prompt = originalPrompt;
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(trustHome, { recursive: true, force: true });
  });

  test("prompts for an untrusted samecmd.yml command and blocks on rejection", async () => {
    let promptCount = 0;
    globalThis.prompt = () => {
      promptCount++;
      return "n";
    };

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(1);
    expect(promptCount).toBe(1);
    expect(await getTrustState(configPath, await Bun.file(configPath).text())).toBe("distrusted");
  });

  test("prompts and persists trust on approval, then runs the command", async () => {
    globalThis.prompt = () => "y";

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(0);
    expect(await getTrustState(configPath, await Bun.file(configPath).text())).toBe("trusted");
  });

  test("answering never blocks the config, so the next run is refused without asking", async () => {
    globalThis.prompt = () => "never";
    expect(await runCommand("dev", [], false, fake())).toBe(1);
    expect(await getTrustState(configPath, await Bun.file(configPath).text())).toBe("blocked");

    globalThis.prompt = () => {
      throw new Error("prompt should not be called after never");
    };
    expect(await runCommand("dev", [], false, fake())).toBe(1);
  });

  test("with-config: a distrusted samecmd.yml command is refused without prompting", async () => {
    await distrustConfig(configPath);
    globalThis.prompt = () => {
      throw new Error("prompt should not be called for a distrusted config");
    };

    expect(await runCommand("dev", [], false, fake())).toBe(1);
    // Catalog commands in the same project still run.
    expect(await runCommand("test", [], false, fake())).toBe(0);
  });

  test("does not prompt once the config is already trusted", async () => {
    await trustConfig(configPath, await Bun.file(configPath).text());
    globalThis.prompt = () => {
      throw new Error("prompt should not be called for an already-trusted config");
    };

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(0);
  });

  test("does not prompt for a catalog-origin command", async () => {
    globalThis.prompt = () => {
      throw new Error("prompt should not be called for a catalog command");
    };

    // "test" isn't touched by with-config's samecmd.yml, so it stays a catalog command.
    const exitCode = await runCommand("test", [], false, fake());

    expect(exitCode).toBe(0);
  });
});

describe("buildInvocation", () => {
  const catalog = (cmd: string) => ({ cmd, origin: "catalog" as const });

  test("passes args as positional params, never as shell text", () => {
    const inv = buildInvocation(catalog("pnpm run lint"), [
      "a b",
      "$(echo PWNED)",
      "x;echo INJECTED",
    ]);
    expect(inv.script).toBe('pnpm run lint "$@"');
    expect(inv.args).toEqual(["a b", "$(echo PWNED)", "x;echo INJECTED"]);
    expect(inv.display).toBe("pnpm run lint 'a b' '$(echo PWNED)' 'x;echo INJECTED'");
  });

  test("args survive sh -c literally", async () => {
    const inv = buildInvocation(catalog("printf '%s|'"), [
      "a b",
      "$(echo PWNED)",
      "x;echo INJECTED",
    ]);
    const proc = Bun.spawn(["sh", "-c", inv.script, "sh", ...inv.args], { stdout: "pipe" });
    expect(await new Response(proc.stdout).text()).toBe("a b|$(echo PWNED)|x;echo INJECTED|");
  });

  test("npm gets `--` before user args so it doesn't swallow flags", () => {
    expect(buildInvocation(catalog("npm run lint"), ["--watch"]).args).toEqual(["--", "--watch"]);
    expect(buildInvocation(catalog("npm test"), ["--", "--watch"]).args).toEqual(["--", "--watch"]);
    expect(buildInvocation(catalog("npm test"), []).script).toBe("npm test");
  });

  test("composer scripts get `--`, but `npm install` flags go to npm itself", () => {
    expect(buildInvocation(catalog("composer run test"), ["-v"]).args).toEqual(["--", "-v"]);
    expect(buildInvocation(catalog("npm install"), ["--force"]).args).toEqual(["--force"]);
    expect(buildInvocation(catalog("composer install"), ["--no-dev"]).args).toEqual(["--no-dev"]);
  });

  test("Task gets `--` before user args so they arrive as CLI_ARGS", () => {
    expect(buildInvocation(catalog("task test"), ["--watch"]).args).toEqual(["--", "--watch"]);
  });

  test("other package managers and samecmd.yml commands get args unchanged", () => {
    expect(buildInvocation(catalog("pnpm test"), ["--watch"]).args).toEqual(["--watch"]);
    expect(buildInvocation({ cmd: "npm run x", origin: "config" }, ["--watch"]).args).toEqual([
      "--watch",
    ]);
  });

  test("a body that places $@ itself doesn't get args appended twice", () => {
    const inv = buildInvocation({ cmd: 'echo start "$@"', origin: "config" }, ["x"]);
    expect(inv.script).toBe('echo start "$@"');
    expect(inv.args).toEqual(["x"]);
  });
});
