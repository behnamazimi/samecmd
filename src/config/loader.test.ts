import { describe, test, expect, afterEach } from "bun:test";
import { loadConfig, normalizeCommandConfig } from "./loader";
import { resolve, join } from "node:path";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

describe("loadConfig", () => {
  test("loads config from with-config project", async () => {
    const exampleDir = resolve(__dirname, "../../examples/with-config");
    const result = await loadConfig(exampleDir);

    expect(result.configPath).not.toBeNull();
    expect(result.config).not.toBeNull();
    expect(result.error).toBeNull();
    expect(result.config?.commands?.dev).toBeDefined();
  });

  test("returns null when no config found", async () => {
    const exampleDir = resolve(__dirname, "../../examples/node-npm");
    const result = await loadConfig(exampleDir);

    expect(result.configPath).toBeNull();
    expect(result.config).toBeNull();
    expect(result.error).toBeNull();
  });

  describe("git boundary", () => {
    let tmpRoot: string;

    afterEach(async () => {
      await rm(tmpRoot, { recursive: true, force: true });
    });

    test("does not pick up a samecmd.yml placed above the .git boundary", async () => {
      tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-loader-boundary-"));
      await Bun.write(join(tmpRoot, "samecmd.yml"), "commands:\n  dev: outside\n");
      const repo = join(tmpRoot, "repo");
      const nested = join(repo, "nested");
      await mkdir(nested, { recursive: true });
      await mkdir(join(repo, ".git"), { recursive: true });
      await Bun.write(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");

      const result = await loadConfig(nested);

      expect(result.configPath).toBeNull();
      expect(result.config).toBeNull();
    });
  });
});

describe("normalizeCommandConfig", () => {
  test("normalizes string command", () => {
    const result = normalizeCommandConfig("npm run dev");
    expect(result.cmd).toBe("npm run dev");
    expect(result.description).toBeUndefined();
  });

  test("normalizes object command with description", () => {
    const result = normalizeCommandConfig({
      cmd: "npm run dev",
      description: "Start dev server",
    });
    expect(result.cmd).toBe("npm run dev");
    expect(result.description).toBe("Start dev server");
  });

  test("throws on invalid config", () => {
    expect(() => normalizeCommandConfig({} as any)).toThrow();
  });
});
