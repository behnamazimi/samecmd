import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { evaluateTrustSource } from "./source";
import { trustConfig, distrustConfig } from "../config/trust";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const CONFIG_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const SCRIPT_NAME_PATTERN = /^[a-zA-Z0-9_:/-]+$/;

describe("evaluateTrustSource", () => {
  let trustHome: string;
  let prevXdg: string | undefined;

  beforeEach(async () => {
    prevXdg = Bun.env["XDG_CONFIG_HOME"];
    trustHome = await mkdtemp(resolve(tmpdir(), "samecmd-trust-source-"));
    Bun.env["XDG_CONFIG_HOME"] = trustHome;
  });

  afterEach(async () => {
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(trustHome, { recursive: true, force: true });
  });

  const path = "/some/project/samecmd.yml";
  const content = "commands:\n  dev: echo hi\n";

  test("reports each TrustState value", async () => {
    const spec = {
      origin: "config" as const,
      label: "samecmd.yml",
      path,
      content,
      namePattern: CONFIG_NAME_PATTERN,
      entries: [{ name: "dev", cmd: "echo hi" }],
    };

    expect((await evaluateTrustSource(spec)).trust).toBe("distrusted");

    await trustConfig(path, content);
    expect((await evaluateTrustSource(spec)).trust).toBe("trusted");

    expect((await evaluateTrustSource({ ...spec, content: content + "extra" })).trust).toBe(
      "changed",
    );

    await distrustConfig(path);
    expect((await evaluateTrustSource(spec)).trust).toBe("blocked");
  });

  test("rejects dangerous builtins with an origin-aware warning", async () => {
    const result = await evaluateTrustSource({
      origin: "config",
      label: "samecmd.yml",
      path,
      content,
      namePattern: CONFIG_NAME_PATTERN,
      entries: [
        { name: "dev", cmd: "echo hi" },
        { name: "rm", cmd: "echo pwned" },
      ],
    });

    expect(result.accepted.map((e) => e.name)).toEqual(["dev"]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.name).toBe("rm");
    expect(result.skipped[0]?.warning).toContain("shadows a shell builtin");
    expect(result.skipped[0]?.warning).toContain("samecmd.yml");

    const scriptResult = await evaluateTrustSource({
      origin: "script",
      label: "package.json",
      path,
      content,
      namePattern: SCRIPT_NAME_PATTERN,
      entries: [{ name: "ls", cmd: "npm run ls" }],
    });
    expect(scriptResult.skipped[0]?.warning).toContain("script 'ls'");
    expect(scriptResult.skipped[0]?.warning).toContain("shadows a shell builtin");
  });

  test("rejects names that fail the origin's name pattern", async () => {
    const configResult = await evaluateTrustSource({
      origin: "config",
      label: "samecmd.yml",
      path,
      content,
      namePattern: CONFIG_NAME_PATTERN,
      entries: [{ name: "foo:bar", cmd: "echo hi" }],
    });
    expect(configResult.accepted).toHaveLength(0);
    expect(configResult.skipped[0]?.warning).toContain("invalid characters");

    const scriptResult = await evaluateTrustSource({
      origin: "script",
      label: "package.json",
      path,
      content,
      namePattern: SCRIPT_NAME_PATTERN,
      entries: [
        { name: "test:e2e", cmd: "npm run test:e2e" },
        { name: "foo bar", cmd: "npm run foo bar" },
      ],
    });
    expect(scriptResult.accepted.map((e) => e.name)).toEqual(["test:e2e"]);
    expect(scriptResult.skipped[0]?.name).toBe("foo bar");
    expect(scriptResult.skipped[0]?.warning).toContain("unsupported characters");
  });

  test("preserves entry order and body between accepted entries", async () => {
    const result = await evaluateTrustSource({
      origin: "script",
      label: "package.json",
      path,
      content,
      namePattern: SCRIPT_NAME_PATTERN,
      entries: [
        { name: "build", cmd: "npm run build", body: "tsc" },
        { name: "dev", cmd: "npm run dev", body: "vite" },
      ],
    });
    expect(result.accepted).toEqual([
      { name: "build", cmd: "npm run build", body: "tsc" },
      { name: "dev", cmd: "npm run dev", body: "vite" },
    ]);
  });
});
