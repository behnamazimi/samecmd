import { describe, test, expect, afterEach } from "bun:test";
import {
  checkPackageJsonScripts,
  checkTaskFileTargets,
  getAllPackageJsonScripts,
  parseJustfileRecipes,
  parseTaskfileTasks,
  taskFileTargetMap,
  readTaskFile,
  nodeLockfileCandidates,
  COMMAND_SCRIPT_ALIASES,
  STACK_DEFINITIONS,
  sortByPriority,
  type StackType,
} from "./stacks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function makeTempProject(scripts: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
  await Bun.write(join(dir, "package.json"), JSON.stringify({ scripts }));
  return dir;
}

describe("COMMAND_SCRIPT_ALIASES integrity", () => {
  test("no alias value appears under more than one canonical key", () => {
    const seen = new Map<string, string>(); // alias → canonical
    for (const [canonical, aliases] of Object.entries(COMMAND_SCRIPT_ALIASES)) {
      for (const alias of aliases!) {
        if (seen.has(alias)) {
          throw new Error(
            `Alias "${alias}" is listed under both "${seen.get(alias)}" and "${canonical}"`,
          );
        }
        seen.set(alias, canonical);
      }
    }
  });

  test("no alias value duplicated within the same canonical key", () => {
    for (const [canonical, aliases] of Object.entries(COMMAND_SCRIPT_ALIASES)) {
      const unique = new Set(aliases);
      expect(unique.size).toBe(aliases!.length);
      if (unique.size !== aliases!.length) {
        throw new Error(`Canonical "${canonical}" has duplicate alias entries`);
      }
    }
  });

  test("no alias value matches a canonical key name", () => {
    const canonicals = new Set(Object.keys(COMMAND_SCRIPT_ALIASES));
    for (const [canonical, aliases] of Object.entries(COMMAND_SCRIPT_ALIASES)) {
      for (const alias of aliases!) {
        if (canonicals.has(alias)) {
          throw new Error(`Alias "${alias}" under "${canonical}" shadows another canonical key`);
        }
      }
    }
  });
});

describe("sortByPriority", () => {
  test("orders the full priority table ascending, Make first, Docker last", () => {
    const stacks = Object.keys(STACK_DEFINITIONS) as StackType[];
    const shuffled = [...stacks].reverse().map((stack) => ({ stack }));
    const sorted = sortByPriority(shuffled);
    expect(sorted.map((s) => s.stack)).toEqual(
      [...stacks].sort((a, b) => STACK_DEFINITIONS[a].priority - STACK_DEFINITIONS[b].priority),
    );
    expect(sorted[0]?.stack).toBe("make");
    expect(sorted[sorted.length - 1]?.stack).toBe("docker");
  });

  test("every stack has a distinct priority", () => {
    const priorities = Object.values(STACK_DEFINITIONS).map((d) => d.priority);
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  test("does not mutate the input array", () => {
    const items = [{ stack: "node-npm" as StackType }, { stack: "make" as StackType }];
    const original = [...items];
    sortByPriority(items);
    expect(items).toEqual(original);
  });

  test("is stable for equal-priority items", () => {
    const a = { stack: "make" as StackType, id: "a" };
    const b = { stack: "make" as StackType, id: "b" };
    const sorted = sortByPriority([a, b]);
    expect(sorted.map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("nodeLockfileCandidates", () => {
  test("pins the exact current list, in order", () => {
    expect(nodeLockfileCandidates()).toEqual([
      { file: "pnpm-lock.yaml", stack: "node-pnpm" },
      { file: "yarn.lock", stack: "node-yarn" },
      { file: "bun.lockb", stack: "node-bun" },
      { file: "bun.lock", stack: "node-bun" },
    ]);
  });

  test("never includes node-npm", () => {
    expect(nodeLockfileCandidates().some((c) => c.stack === "node-npm")).toBe(false);
  });

  test("covers every node-* stack except npm", () => {
    const nodeStacks = Object.keys(STACK_DEFINITIONS).filter((s) => s.startsWith("node-"));
    const distinctStacks = new Set(nodeLockfileCandidates().map((c) => c.stack));
    expect(distinctStacks.size).toBe(nodeStacks.length - 1);
  });
});

describe("checkPackageJsonScripts", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("returns canonical name when script exists directly", async () => {
    dir = await makeTempProject({ fmt: "prettier --write ." });
    const result = await checkPackageJsonScripts(dir, ["fmt"]);
    expect(result.get("fmt")).toBe("fmt");
  });

  test("resolves alias when canonical is absent", async () => {
    dir = await makeTempProject({ format: "prettier --write ." });
    const result = await checkPackageJsonScripts(dir, ["fmt"]);
    expect(result.get("fmt")).toBe("format");
  });

  test("prefers canonical over alias when both exist", async () => {
    dir = await makeTempProject({ fmt: "prettier .", format: "prettier ." });
    const result = await checkPackageJsonScripts(dir, ["fmt"]);
    expect(result.get("fmt")).toBe("fmt");
  });

  test("resolves colon-separated alias (lint:format)", async () => {
    dir = await makeTempProject({ "lint:format": "prettier --write ." });
    const result = await checkPackageJsonScripts(dir, ["fmt"]);
    expect(result.get("fmt")).toBe("lint:format");
  });

  test("resolves typecheck via check-types alias", async () => {
    dir = await makeTempProject({ "check-types": "tsc --noEmit" });
    const result = await checkPackageJsonScripts(dir, ["typecheck"]);
    expect(result.get("typecheck")).toBe("check-types");
  });

  test("returns nothing when neither canonical nor aliases exist", async () => {
    dir = await makeTempProject({ dev: "vite" });
    const result = await checkPackageJsonScripts(dir, ["fmt"]);
    expect(result.has("fmt")).toBe(false);
  });

  test("both fmt and format registered independently when both exist", async () => {
    dir = await makeTempProject({ fmt: "prettier .", format: "prettier --write ." });
    const result = await checkPackageJsonScripts(dir, ["fmt", "format"]);
    expect(result.get("fmt")).toBe("fmt");
    expect(result.get("format")).toBe("format");
  });
});

describe("checkTaskFileTargets", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("detects target that exists at line start", async () => {
    dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
    await Bun.write(join(dir, "Makefile"), "test:\n\techo test\n");
    const result = await checkTaskFileTargets("make", dir, ["test"]);
    expect(result.has("test")).toBe(true);
  });

  test("does not match target name that is a suffix of another target", async () => {
    dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
    await Bun.write(join(dir, "Makefile"), "integration-test:\n\techo integration\n");
    const result = await checkTaskFileTargets("make", dir, ["test"]);
    expect(result.has("test")).toBe(false);
  });

  test("returns empty set when Makefile does not exist", async () => {
    dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
    const result = await checkTaskFileTargets("make", dir, ["test", "build"]);
    expect(result.size).toBe(0);
  });
});

describe("getAllPackageJsonScripts", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("returns all scripts, not just catalog matches", async () => {
    dir = await makeTempProject({ build: "tsc", "my-script": "echo hi" });
    const result = await getAllPackageJsonScripts(dir);
    expect(result).toEqual({ build: "tsc", "my-script": "echo hi" });
  });

  test("returns empty object when package.json is missing", async () => {
    dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
    const result = await getAllPackageJsonScripts(dir);
    expect(result).toEqual({});
  });
});

describe("taskFileTargetMap", () => {
  test("returns all targets, not just catalog matches", () => {
    expect(
      taskFileTargetMap("make", "build:\n\techo build\n\ndeploy-staging:\n\techo deploy\n"),
    ).toEqual({
      build: "make build",
      "deploy-staging": "make deploy-staging",
    });
  });

  test("excludes pattern rules, .PHONY, and := / ::= assignments", () => {
    const text =
      ".PHONY: build\nCFLAGS := -Wall\nVERSION ::= 1\nPORT:=80\n%.o: %.c\n\tcc -c $<\nbuild:\n\techo build\n";
    expect(Object.keys(taskFileTargetMap("make", text))).toEqual(["build"]);
  });

  test("splits multi-target lines and accepts double-colon rules", () => {
    expect(
      Object.keys(taskFileTargetMap("make", "build test: deps\n\techo\nlint::\n\techo\n")),
    ).toEqual(["build", "test", "lint"]);
  });
});

describe("readTaskFile", () => {
  let dir: string;

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("returns null when there is no Makefile", async () => {
    dir = await mkdtemp(join(tmpdir(), "samecmd-test-"));
    expect(await readTaskFile("make", dir)).toBeNull();
  });
});

describe("parseJustfileRecipes", () => {
  test("finds recipes, quiet recipes, parameters and aliases", () => {
    const text = [
      "alias fmt := format",
      "build:",
      "  echo",
      "@format: build",
      "deploy env='a:b' *rest:",
      'serve addr="0.0.0.0:80": build',
      "[no-cd]",
      "lint:",
    ].join("\n");
    expect(parseJustfileRecipes(text)).toEqual([
      "fmt",
      "build",
      "format",
      "deploy",
      "serve",
      "lint",
    ]);
  });

  test("skips assignments, settings, imports, comments, bodies and private recipes", () => {
    const text = [
      'image := "a:b"',
      'export TOKEN := "x"',
      'set shell := ["sh", "-c"]',
      "import 'foo:bar'",
      "# note: comment",
      "_helper:",
      "  indented: line",
      "[private]",
      "seed:",
      "[no-cd, private]",
      "clean:",
    ].join("\n");
    expect(parseJustfileRecipes(text)).toEqual([]);
  });

  test("handles CRLF files", () => {
    expect(parseJustfileRecipes("[private]\r\nseed:\r\n  x\r\ntest a:\r\n  x\r\n")).toEqual([
      "test",
    ]);
  });
});

describe("parseTaskfileTasks", () => {
  test("finds every task shape and aliases; skips internal and wildcard tasks", () => {
    const text = `
version: "3"
tasks:
  build: go build
  test:
    aliases: [t]
    cmds: [go test]
  lint:
    - golangci-lint run
  empty:
  "db:migrate": echo
  seed:
    internal: true
  "start:*": echo
`;
    expect(parseTaskfileTasks(text)).toEqual(["build", "test", "t", "lint", "empty", "db:migrate"]);
  });

  test("returns nothing for broken or task-less files", () => {
    for (const text of ["", "version: 3", "tasks: [a]", "tasks: {a: [", "- a"]) {
      expect(parseTaskfileTasks(text)).toEqual([]);
    }
  });
});
