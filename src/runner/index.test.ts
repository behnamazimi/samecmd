import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { runCommand } from "./index";
import { createFakeExecutor } from "./executor.fake";
import { setWriter } from "../cli-ui";
import { getTrustState, trustConfig } from "../config/trust";

describe("runCommand trust gating", () => {
  const originalCwd = process.cwd();
  const originalConfirm = globalThis.confirm;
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
    globalThis.confirm = originalConfirm;
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(trustHome, { recursive: true, force: true });
  });

  test("prompts for an untrusted samecmd.yml command and blocks on rejection", async () => {
    let promptCount = 0;
    globalThis.confirm = () => {
      promptCount++;
      return false;
    };

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(1);
    expect(promptCount).toBe(1);
    expect(await getTrustState(configPath, await Bun.file(configPath).text())).toBe("distrusted");
  });

  test("prompts and persists trust on approval, then runs the command", async () => {
    globalThis.confirm = () => true;

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(0);
    expect(await getTrustState(configPath, await Bun.file(configPath).text())).toBe("trusted");
  });

  test("does not prompt once the config is already trusted", async () => {
    await trustConfig(configPath, await Bun.file(configPath).text());
    globalThis.confirm = () => {
      throw new Error("confirm should not be called for an already-trusted config");
    };

    const exitCode = await runCommand("dev", [], false, fake());

    expect(exitCode).toBe(0);
  });

  test("does not prompt for a catalog-origin command", async () => {
    globalThis.confirm = () => {
      throw new Error("confirm should not be called for a catalog command");
    };

    // "test" isn't touched by with-config's samecmd.yml, so it stays a catalog command.
    const exitCode = await runCommand("test", [], false, fake());

    expect(exitCode).toBe(0);
  });
});
