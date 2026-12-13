import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { parseRunArgs, runCommand } from "./index";
import { createFakeExecutor } from "./executor.fake";
import { setWriter } from "../cli-ui";

describe("runCommand with a fake executor", () => {
  const originalCwd = process.cwd();
  const exampleDir = resolve(originalCwd, "examples/with-config");

  let restoreWriter: () => void;

  beforeEach(() => {
    restoreWriter = setWriter({ writeStdout: () => {}, writeStderr: () => {} });
    process.chdir(exampleDir);
  });

  afterEach(() => {
    restoreWriter();
    process.chdir(originalCwd);
  });

  test("returns the executor's exit code verbatim", async () => {
    const { executor } = createFakeExecutor(7);

    const exitCode = await runCommand("test", [], false, executor);

    expect(exitCode).toBe(7);
  });

  test("passes the resolved command and project root to the executor", async () => {
    const { executor, calls } = createFakeExecutor(0);

    await runCommand("test", [], false, executor);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.cwd).toBe(exampleDir);
    expect(calls[0]!.command.length).toBeGreaterThan(0);
  });

  test("removes the SIGINT listener after the process exits", async () => {
    const { executor } = createFakeExecutor(0);
    const before = process.listenerCount("SIGINT");

    await runCommand("test", [], false, executor);

    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  test("does not accumulate SIGINT listeners across sequential calls", async () => {
    const before = process.listenerCount("SIGINT");

    await runCommand("test", [], false, createFakeExecutor(0).executor);
    await runCommand("test", [], false, createFakeExecutor(0).executor);
    await runCommand("test", [], false, createFakeExecutor(0).executor);
    await runCommand("test", [], false, createFakeExecutor(0).executor);

    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  test("node-npm dry run: `--` before user args, each arg shell-quoted", async () => {
    process.chdir(resolve(originalCwd, "examples/node-npm"));
    let stdout = "";
    restoreWriter();
    restoreWriter = setWriter({ writeStdout: (t) => (stdout += t), writeStderr: () => {} });

    const exitCode = await runCommand("lint", ["--fix", "src/a b.ts", "$(rm -rf x)"], true);

    expect(exitCode).toBe(0);
    expect(stdout).toBe("npm run lint -- --fix 'src/a b.ts' '$(rm -rf x)'\n");
  });

  test("node-npm run: user args reach the executor as separate positional params", async () => {
    process.chdir(resolve(originalCwd, "examples/node-npm"));
    const { executor, calls } = createFakeExecutor(0);

    await runCommand("lint", ["a b", "x;echo INJECTED"], false, executor);

    expect(calls[0]!.command).toBe('npm run lint "$@"');
    expect(calls[0]!.args).toEqual(["--", "a b", "x;echo INJECTED"]);
  });

  test("node-npm/src: runs from the project root with SAMECMD_CWD set to the subfolder", async () => {
    const subDir = resolve(originalCwd, "examples/node-npm/src");
    process.chdir(subDir);
    const { executor, calls } = createFakeExecutor(0);

    await runCommand("lint", [], false, executor);

    expect(calls[0]!.cwd).toBe(resolve(originalCwd, "examples/node-npm"));
    expect(calls[0]!.env?.SAMECMD_CWD).toBe(process.cwd());
  });

  test("node-npm: `build -- --dry-run` sends --dry-run to the tool instead of dry-running", async () => {
    process.chdir(resolve(originalCwd, "examples/node-npm"));
    const { executor, calls } = createFakeExecutor(0);

    // What the generated `build` function passes for `build -- --dry-run`.
    const { args, dryRun } = parseRunArgs(["--", "--", "--dry-run"]);
    await runCommand("build", args, dryRun, executor);

    expect(dryRun).toBe(false);
    expect(calls[0]!.command).toBe('npm run build "$@"');
    expect(calls[0]!.args).toEqual(["--", "--dry-run"]);
  });
});

describe("parseRunArgs", () => {
  test("a trailing --dry-run is samecmd's own flag and isn't passed on", () => {
    expect(parseRunArgs(["--", "--fix", "--dry-run"])).toEqual({ args: ["--fix"], dryRun: true });
    expect(parseRunArgs(["--dry-run"])).toEqual({ args: [], dryRun: true });
    expect(parseRunArgs(["--dry-run", "--", "x"])).toEqual({ args: ["x"], dryRun: true });
  });

  test("--dry-run anywhere else, or after an escaping `--`, belongs to the tool", () => {
    expect(parseRunArgs(["--", "--dry-run", "x"])).toEqual({
      args: ["--dry-run", "x"],
      dryRun: false,
    });
    expect(parseRunArgs(["--", "--", "--dry-run"])).toEqual({
      args: ["--", "--dry-run"],
      dryRun: false,
    });
  });
});
