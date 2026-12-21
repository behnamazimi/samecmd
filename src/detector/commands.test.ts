import { describe, test, expect, afterEach } from "bun:test";
import {
  resolveCommands,
  resolveTaskRunnerCommand,
  resolveStackOverride,
  findFallbackCommand,
} from "./commands";
import { STACK_DEFINITIONS } from "./stacks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function makeTempProject(scripts: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
  await Bun.write(join(dir, "package.json"), JSON.stringify({ scripts }));
  return dir;
}

describe("resolveCommands", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("node stack resolves an aliased script (lint:format -> fmt)", async () => {
    dir = await makeTempProject({ "lint:format": "prettier --write ." });
    const commands = await resolveCommands(dir, "node-npm", STACK_DEFINITIONS["node-npm"], [], []);
    const fmt = commands.find((c) => c.name === "fmt");
    expect(fmt).toEqual({ name: "fmt", cmd: "npm run lint:format" });
  });

  test("npm alias for a direct-run command goes through `npm run`", async () => {
    dir = await makeTempProject({ "test:unit": "vitest", preview: "vite preview" });
    const commands = await resolveCommands(dir, "node-npm", STACK_DEFINITIONS["node-npm"], [], []);
    expect(commands.find((c) => c.name === "test")?.cmd).toBe("npm run test:unit");
    expect(commands.find((c) => c.name === "start")?.cmd).toBe("npm run preview");
  });

  test("command with no matching script is skipped", async () => {
    dir = await makeTempProject({ "lint:format": "prettier --write ." });
    const commands = await resolveCommands(dir, "node-npm", STACK_DEFINITIONS["node-npm"], [], []);
    expect(commands.some((c) => c.name === "build")).toBe(false);
  });
});

describe("resolveTaskRunnerCommand", () => {
  test("target present resolves directly", async () => {
    const warnings: string[] = [];
    const result = await resolveTaskRunnerCommand(
      "make",
      "test",
      "make test",
      new Set(["test"]),
      [{ indicator: "Makefile", stack: "make" }],
      "/nonexistent",
      warnings,
    );
    expect(result).toEqual({ name: "test", cmd: "make test" });
    expect(warnings).toEqual([]);
  });

  test("falls back when target is absent and no other indicator resolves it", async () => {
    const warnings: string[] = [];
    const result = await resolveTaskRunnerCommand(
      "make",
      "test",
      "make test",
      new Set(),
      [{ indicator: "Makefile", stack: "make" }],
      "/nonexistent",
      warnings,
    );
    expect(result).toBeNull();
    expect(warnings).toEqual([]);
  });
});

describe("findFallbackCommand", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("splices the aliased script when a secondary node indicator has it", async () => {
    dir = await makeTempProject({ "lint:format": "prettier --write ." });
    const result = await findFallbackCommand(
      "fmt",
      [
        { indicator: "Makefile", stack: "make" },
        { indicator: "package.json", stack: "node-npm" },
      ],
      dir,
    );
    expect(result).toEqual({
      name: "fmt",
      cmd: "npm run lint:format",
    });
  });
});

describe("resolveStackOverride", () => {
  test("go lint falls back to go vet when golangci-lint is missing", () => {
    const warnings: string[] = [];
    const result = resolveStackOverride("go", "lint", "golangci-lint run", warnings);
    if (Bun.which("golangci-lint")) {
      expect(result).toEqual({ name: "lint", cmd: "golangci-lint run" });
    } else {
      expect(result).toEqual({ name: "lint", cmd: "go vet ./..." });
      expect(warnings.some((w) => w.includes("golangci-lint"))).toBe(true);
    }
  });

  test("non-go stacks pass the base command through unchanged", () => {
    const warnings: string[] = [];
    const result = resolveStackOverride("rust", "build", "cargo build", warnings);
    expect(result).toEqual({ name: "build", cmd: "cargo build" });
    expect(warnings).toEqual([]);
  });
});
