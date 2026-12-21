import { describe, test, expect, afterEach, beforeEach, spyOn, type Mock } from "bun:test";
import { detectProject } from "./index";
import { STACK_DEFINITIONS } from "./stacks";
import { resolve, join } from "node:path";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";

describe("detectProject", () => {
  test("detects npm project", async () => {
    const exampleDir = resolve(__dirname, "../../examples/node-npm");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.detectedStack).toBe("node-npm");
    expect(result.stackName).toBe("Node/npm");
    expect(result.commands.length).toBeGreaterThan(0);
  });

  test("detects pnpm project with higher priority", async () => {
    const exampleDir = resolve(__dirname, "../../examples/node-pnpm");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.detectedStack).toBe("node-pnpm");
    expect(result.stackName).toBe("Node/pnpm");
  });

  test("detects makefile project", async () => {
    const exampleDir = resolve(__dirname, "../../examples/make-project");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.detectedStack).toBe("make");
    expect(result.stackName).toBe("Make");
  });

  test("makefile wins priority in multi-stack", async () => {
    const exampleDir = resolve(__dirname, "../../examples/multi-stack");
    const result = await detectProject(exampleDir);

    expect(result.detectedStack).toBe("make");
    expect(result.allIndicators.length).toBeGreaterThan(1);
  });

  test("detects uv project via uv.lock", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-uv-project");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.allIndicators.some((i) => i.stack === "python-uv")).toBe(true);
  });

  test("detects poetry project via poetry.lock", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-poetry");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.allIndicators.some((i) => i.stack === "python-poetry")).toBe(true);
  });

  test("detects pdm project via pdm.lock", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-pdm");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.allIndicators.some((i) => i.stack === "python-pdm")).toBe(true);
  });

  test("detects hatch project via pyproject.toml when no lockfile present", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-hatch-with-config");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.allIndicators.some((i) => i.stack === "python-hatch")).toBe(true);
  });

  test("uv common but hatch skipped when pyproject.toml lacks [tool.hatch]", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-uv-project");
    const result = await detectProject(exampleDir);

    const stacks = result.allIndicators.map((i) => i.stack);
    expect(stacks).toContain("python-uv");
    expect(stacks).not.toContain("python-hatch");
  });

  test("returns null for non-project directory", async () => {
    const result = await detectProject("/tmp");

    expect(result.projectRoot).toBeNull();
    expect(result.detectedStack).toBeNull();
  });

  test("detects bun project via text-format bun.lock", async () => {
    const exampleDir = resolve(__dirname, "../../examples/node-bun-text-lock");
    const result = await detectProject(exampleDir);

    expect(result.projectRoot).toBe(exampleDir);
    expect(result.detectedStack).toBe("node-bun");
    expect(result.stackName).toBe("Node/bun");
    expect(result.commands.some((c) => c.name === "migrate")).toBe(true);
    expect(result.commands.some((c) => c.name === "e2e")).toBe(true);
  });

  test("go lint resolves based on golangci-lint availability", async () => {
    const exampleDir = resolve(__dirname, "../../examples/go-project");
    let installed = ["go", "golangci-lint"];
    const which = spyOn(Bun, "which").mockImplementation((bin) =>
      installed.includes(bin) ? `/bin/${bin}` : null,
    );
    const lint = (r: Awaited<ReturnType<typeof detectProject>>) =>
      r.commands.find((c) => c.name === "lint")?.cmd;
    try {
      expect(lint(await detectProject(exampleDir))).toBe("golangci-lint run");
      installed = ["go"];
      const result = await detectProject(exampleDir);
      expect(lint(result)).toBe("go vet ./...");
      expect(result.warnings.some((w) => w.includes("golangci-lint"))).toBe(true);
    } finally {
      which.mockRestore();
    }
  });
});

describe("git boundary with no stack indicator", () => {
  let tmpRoot: string;

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  test("resolves projectRoot to the .git root even with no stack indicator present", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-gitroot-"));
    await mkdir(join(tmpRoot, ".git"), { recursive: true });
    await Bun.write(join(tmpRoot, ".git", "HEAD"), "ref: refs/heads/main\n");
    const nested = join(tmpRoot, "docs", "nested");
    await mkdir(nested, { recursive: true });

    const result = await detectProject(nested);
    expect(result.projectRoot).toBe(realpathSync(tmpRoot));
    expect(result.detectedStack).toBeNull();
  });
});

describe("monorepo workspace upgrade", () => {
  let tmpRoot: string;

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  test("upgrades node-npm to node-pnpm when pnpm-lock.yaml found in parent", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-mono-"));
    await Bun.write(join(tmpRoot, "pnpm-lock.yaml"), "");
    const pkgDir = join(tmpRoot, "packages", "api");
    await mkdir(pkgDir, { recursive: true });
    await Bun.write(
      join(pkgDir, "package.json"),
      JSON.stringify({ scripts: { dev: "node index.js", build: "tsc" } }),
    );

    const result = await detectProject(pkgDir);
    expect(result.projectRoot).toBe(realpathSync(pkgDir));
    expect(result.detectedStack).toBe("node-pnpm");
    const devCmd = result.commands.find((c) => c.name === "dev");
    expect(devCmd?.cmd).toBe("pnpm run dev");
  });
});

describe("example projects", () => {
  test("node-npm: an alias of a direct-run command resolves through `npm run`", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/node-npm"));
    // `test` exists, so it stays `npm test`; `start` only has the `preview` alias.
    expect(result.commands.find((c) => c.name === "test")?.cmd).toBe("npm test");
    expect(result.commands.find((c) => c.name === "start")?.cmd).toBe("npm run preview");
  });

  test("make-project: a `docs:=` variable assignment isn't mistaken for a target", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/make-project"));
    expect(result.commands.map((c) => c.name)).not.toContain("docs");
    expect(result.commands.map((c) => c.name)).toContain("test");
  });

  test("docker-project: clean keeps named volumes", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/docker-project"));
    expect(result.detectedStack).toBe("docker");
    expect(STACK_DEFINITIONS.docker.commands.clean).toBe("docker compose down");
    // Commands are only registered when docker is installed.
    const clean = result.commands.find((c) => c.name === "clean");
    if (clean) expect(clean.cmd).toBe("docker compose down");
  });

  test("node-python-polyglot: lockfiles from different ecosystems don't warn", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/node-python-polyglot"));
    expect(result.detectedStack).toBe("node-pnpm");
    expect(result.warnings.join("\n")).not.toContain("multiple lockfiles");
  });

  test("two Node lockfiles still warn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "samecmd-locks-"));
    await Bun.write(join(dir, "package.json"), "{}");
    await Bun.write(join(dir, "pnpm-lock.yaml"), "");
    await Bun.write(join(dir, "yarn.lock"), "");
    const result = await detectProject(dir);
    expect(result.warnings.join("\n")).toContain(
      "multiple lockfiles found (pnpm-lock.yaml, yarn.lock)",
    );
    await rm(dir, { recursive: true, force: true });
  });

  test("python-pyproject: a plain pyproject.toml is detected", async () => {
    const exampleDir = resolve(__dirname, "../../examples/python-pyproject");
    const result = await detectProject(exampleDir);
    expect(result.detectedStack).toBe("python-pyproject");
    expect(result.stackName).toBe("Python/pyproject");
    if (result.commands.length > 0) {
      expect(result.commands.find((c) => c.name === "test")?.cmd).toBe("pytest");
      expect(result.commands.some((c) => c.name === "build")).toBe(false);
    }
  });

  test("python-hatch-with-config: a Hatch pyproject.toml isn't also detected as plain pyproject", async () => {
    const result = await detectProject(
      resolve(__dirname, "../../examples/python-hatch-with-config"),
    );
    expect(result.allIndicators.map((i) => i.stack)).not.toContain("python-pyproject");
  });

  test("python-uv-project: uv ships no bare `uv run` dev/start; the Makefile's dev is used", async () => {
    expect(STACK_DEFINITIONS["python-uv"].commands.dev).toBeUndefined();
    expect(STACK_DEFINITIONS["python-uv"].commands.start).toBeUndefined();
    const result = await detectProject(resolve(__dirname, "../../examples/python-uv-project"));
    expect(result.commands.find((c) => c.name === "dev")?.cmd).toBe("make dev");
  });

  test("make-gnumakefile: GNUmakefile, multi-target lines and double-colon rules", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/make-gnumakefile"));
    expect(result.detectedStack).toBe("make");
    const names = result.commands.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["build", "test", "lint", "fmt"]));
    expect(result.commands.find((c) => c.name === "test")?.cmd).toBe("make test");
  });

  test("make-go-fallback: fallbacks get the Go stack's binary check and lint override", async () => {
    const result = await detectProject(resolve(__dirname, "../../examples/make-go-fallback"));
    expect(result.detectedStack).toBe("make");
    const lint = result.commands.find((c) => c.name === "lint");
    if (!Bun.which("go")) {
      expect(lint).toBeUndefined();
      expect(result.commands.map((c) => c.name)).toEqual(["build"]);
    } else if (!Bun.which("golangci-lint")) {
      expect(lint?.cmd).toBe("go vet ./...");
      expect(result.warnings.join("\n")).toContain("golangci-lint not found");
    } else {
      expect(lint?.cmd).toBe("golangci-lint run");
    }
  });
});

describe("detectProject with task runners", () => {
  let which: Mock<typeof Bun.which>;
  let dir: string;

  beforeEach(async () => {
    dir = realpathSync(await mkdtemp(join(tmpdir(), "samecmd-runners-")));
  });

  afterEach(async () => {
    which.mockRestore();
    await rm(dir, { recursive: true, force: true });
  });

  /** Makes exactly these tools "installed", so results don't depend on the machine. */
  function installOnly(...tools: string[]): void {
    which = spyOn(Bun, "which").mockImplementation((bin) =>
      tools.includes(bin) ? `/bin/${bin}` : null,
    );
  }

  const cmds = (result: Awaited<ReturnType<typeof detectProject>>) =>
    Object.fromEntries(result.commands.map((c) => [c.name, c.cmd]));

  test("just-project: recipes and aliases, falling back to package.json", async () => {
    installOnly("just", "npm");
    const result = await detectProject(resolve(__dirname, "../../examples/just-project"));
    expect(result.detectedStack).toBe("just");
    expect(cmds(result)).toEqual({
      deps: "npm install",
      dev: "npm run dev",
      build: "just build",
      test: "just test",
      fmt: "just fmt",
      format: "just format",
    });
    expect(result.warnings.join("\n")).toContain("justfile found but has no 'dev' recipe");
  });

  test("task-project: public tasks and aliases only", async () => {
    installOnly("task");
    const result = await detectProject(resolve(__dirname, "../../examples/task-project"));
    expect(result.detectedStack).toBe("task");
    expect(cmds(result)).toEqual({
      build: "task build",
      test: "task test",
      fmt: "task fmt",
      format: "task format",
    });
  });

  test("a justfile without `just` installed leaves the other stack's commands in place", async () => {
    installOnly("npm");
    const result = await detectProject(resolve(__dirname, "../../examples/just-project"));
    expect(result.detectedStack).toBe("node-npm");
    expect(cmds(result)).toEqual({ deps: "npm install", dev: "npm run dev" });
    expect(result.warnings.join("\n")).toContain("'just' is not installed");
  });

  test("Makefile wins over a justfile, which only fills in recipes it has", async () => {
    installOnly("make", "just");
    await Bun.write(join(dir, "p/Makefile"), "build:\n\techo\n");
    await Bun.write(join(dir, "p/justfile"), "build:\n  echo\ntest:\n  echo\n");
    const result = await detectProject(join(dir, "p"));
    expect(cmds(result)).toEqual({ build: "make build", test: "just test" });
  });

  test("a workspace package's justfile falls back to the workspace's package manager", async () => {
    installOnly("just", "pnpm", "npm");
    await Bun.write(join(dir, "ws/pnpm-lock.yaml"), "");
    await Bun.write(join(dir, "ws/pkg/justfile"), "build:\n  echo\n");
    await Bun.write(join(dir, "ws/pkg/package.json"), '{"scripts":{"dev":"vite"}}');
    const result = await detectProject(join(dir, "ws/pkg"));
    expect(cmds(result)).toEqual({
      deps: "pnpm install",
      dev: "pnpm run dev",
      build: "just build",
    });
  });
});
