import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { runCommand } from "./index";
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
});
