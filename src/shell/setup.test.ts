import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { bashRcFile, runSetup, runTeardown } from "./setup";
import { setWriter } from "../cli-ui";

describe("runSetup / runTeardown", () => {
  let rcFile: string;
  let tmpDir: string;
  let prevShell: string | undefined;
  let restoreWriter: () => void;

  beforeEach(async () => {
    restoreWriter = setWriter({ writeStdout: () => {}, writeStderr: () => {} });
    tmpDir = await mkdtemp(resolve(tmpdir(), "samecmd-rc-"));
    rcFile = resolve(tmpDir, "rcfile");
    prevShell = Bun.env["SHELL"];
    Bun.env["SHELL"] = "/bin/zsh";
  });

  afterEach(async () => {
    restoreWriter();
    if (prevShell === undefined) delete Bun.env["SHELL"];
    else Bun.env["SHELL"] = prevShell;
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("runSetup on an empty file adds the block", async () => {
    await runSetup(rcFile);

    const content = await Bun.file(rcFile).text();
    expect(content).toContain("samecmd init");
    expect(content).toContain("samecmd — universal");
  });

  test("a second runSetup call is a no-op", async () => {
    await runSetup(rcFile);
    const afterFirst = await Bun.file(rcFile).text();

    await runSetup(rcFile);
    const afterSecond = await Bun.file(rcFile).text();

    expect(afterSecond).toBe(afterFirst);
  });

  test("runTeardown removes exactly the inserted lines, leaving unrelated content untouched", async () => {
    await Bun.write(rcFile, "export FOO=bar\n");
    await runSetup(rcFile);

    await runTeardown([rcFile]);

    const content = await Bun.file(rcFile).text();
    expect(content).not.toContain("samecmd");
    expect(content).toContain("export FOO=bar");
  });

  test("runTeardown on a file with no samecmd block writes nothing", async () => {
    await Bun.write(rcFile, "export FOO=bar\n");

    await runTeardown([rcFile]);

    const content = await Bun.file(rcFile).text();
    expect(content).toBe("export FOO=bar\n");
  });

  test("round-trip: runSetup then runTeardown returns the file to its original content", async () => {
    const original = "export FOO=bar\nexport BAZ=qux\n";
    await Bun.write(rcFile, original);

    await runSetup(rcFile);
    await runTeardown([rcFile]);

    const content = await Bun.file(rcFile).text();
    expect(content).toBe(original);
  });

  test("fish gets its own init line, only for interactive shells", async () => {
    Bun.env["SHELL"] = "/opt/homebrew/bin/fish";
    await Bun.write(rcFile, "set -g fish_greeting\n");
    await runSetup(rcFile);
    expect(await Bun.file(rcFile).text()).toContain(
      "\nstatus is-interactive; and samecmd init fish | source\n",
    );
    await runTeardown([rcFile]);
    expect(await Bun.file(rcFile).text()).toBe("set -g fish_greeting\n");
  });

  describe("bashRcFile", () => {
    test("uses ~/.bashrc outside macOS", async () => {
      expect(await bashRcFile("linux", tmpDir)).toBe(resolve(tmpDir, ".bashrc"));
    });

    test("macOS with no login file: creates ~/.bash_profile", async () => {
      expect(await bashRcFile("darwin", tmpDir)).toBe(resolve(tmpDir, ".bash_profile"));
    });

    test("macOS: writes to the existing login file bash actually reads", async () => {
      await Bun.write(resolve(tmpDir, ".profile"), "export PATH=$PATH:/x\n");
      expect(await bashRcFile("darwin", tmpDir)).toBe(resolve(tmpDir, ".profile"));
    });

    test("macOS: uses ~/.bashrc when the login file sources it (ignoring comments)", async () => {
      await Bun.write(resolve(tmpDir, ".bash_profile"), "# source ~/.bashrc\n");
      expect(await bashRcFile("darwin", tmpDir)).toBe(resolve(tmpDir, ".bash_profile"));
      await Bun.write(resolve(tmpDir, ".bash_profile"), "[ -f ~/.bashrc ] && . ~/.bashrc\n");
      expect(await bashRcFile("darwin", tmpDir)).toBe(resolve(tmpDir, ".bashrc"));
    });
  });
});
