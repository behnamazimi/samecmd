export type StackType =
  | "make"
  | "node-pnpm"
  | "node-yarn"
  | "node-bun"
  | "node-npm"
  | "rust"
  | "go"
  | "python-uv"
  | "python-pdm"
  | "python-poetry"
  | "python-hatch"
  | "python-pip"
  | "gradle"
  | "maven"
  | "docker";

interface CommandSpec {
  name: string;
  sortOrder: number;
  aliases?: string[];
}

export const COMMAND_CATALOG = [
  { name: "dev", sortOrder: 0, aliases: ["serve", "develop"] },
  { name: "build", sortOrder: 1, aliases: ["compile", "bundle"] },
  { name: "gen", sortOrder: 2, aliases: ["generate", "codegen", "graphql:codegen", "proto"] },
  { name: "test", sortOrder: 3, aliases: ["vitest", "jest", "test:unit", "test:run"] },
  {
    name: "e2e",
    sortOrder: 4,
    aliases: ["test:e2e", "test:integration", "cypress", "playwright", "e2e:run"],
  },
  { name: "bench", sortOrder: 5, aliases: ["benchmark", "bench:run", "perf"] },
  { name: "lint", sortOrder: 6, aliases: ["eslint", "biome:check", "lint:check", "biome"] },
  {
    name: "fmt",
    sortOrder: 7,
    aliases: [
      "format",
      "prettier",
      "lint:format",
      "format:write",
      "prettier:write",
      "format:fix",
      "biome:format",
    ],
  },
  { name: "format", sortOrder: 8 },
  { name: "prettier", sortOrder: 9 },
  {
    name: "typecheck",
    sortOrder: 10,
    aliases: ["check-types", "type-check", "tsc", "types", "type:check"],
  },
  { name: "check-types", sortOrder: 11 },
  { name: "check", sortOrder: 12 },
  { name: "start", sortOrder: 13, aliases: ["preview"] },
  { name: "clean", sortOrder: 14 },
  {
    name: "migrate",
    sortOrder: 15,
    aliases: ["db:migrate", "migration", "db:up", "migrate:run", "prisma:migrate"],
  },
  { name: "seed", sortOrder: 16, aliases: ["db:seed", "seed:run", "seed:data", "prisma:seed"] },
  { name: "storybook", sortOrder: 17 },
  { name: "storybook-build", sortOrder: 18 },
  { name: "analyze", sortOrder: 19 },
  { name: "depcheck", sortOrder: 20 },
  { name: "docs", sortOrder: 21, aliases: ["docs:dev", "docs:build", "typedoc", "jsdoc"] },
] as const satisfies readonly CommandSpec[];

export type CommandName = (typeof COMMAND_CATALOG)[number]["name"];

export const COMMAND_SCRIPT_ALIASES: Partial<Record<CommandName, string[]>> = Object.fromEntries(
  COMMAND_CATALOG.filter((c): c is typeof c & { aliases: readonly string[] } => "aliases" in c).map(
    (c) => [c.name, [...c.aliases]],
  ),
) as Partial<Record<CommandName, string[]>>;

export interface StackDefinition {
  name: string;
  indicator: string;
  priority: number;
  commands: Partial<Record<CommandName, string>>;
  verifyBinary?: string;
  indicatorVariants?: string[];
  checkIndicator?: (dir: string) => Promise<boolean>;
}

function makeNodeStack(
  pm: "pnpm" | "yarn" | "bun" | "npm",
  indicator: string,
  priority: number,
  extras?: Partial<Pick<StackDefinition, "indicatorVariants" | "checkIndicator">>,
): StackDefinition {
  const directRun: Partial<Record<CommandName, string>> = {
    test: `${pm} test`,
    start: `${pm} start`,
  };
  const commands: Partial<Record<CommandName, string>> = {};
  for (const { name } of COMMAND_CATALOG) {
    commands[name] = directRun[name] ?? `${pm} run ${name}`;
  }
  return {
    name: `Node/${pm}`,
    indicator,
    priority,
    commands,
    verifyBinary: pm,
    ...extras,
  };
}

export const STACK_DEFINITIONS: Record<StackType, StackDefinition> = {
  make: {
    name: "Make",
    indicator: "Makefile",
    priority: 1,
    commands: Object.fromEntries(
      COMMAND_CATALOG.map(({ name }) => [name, `make ${name}`]),
    ) as Partial<Record<CommandName, string>>,
    verifyBinary: "make",
  },
  "node-pnpm": makeNodeStack("pnpm", "pnpm-lock.yaml", 2),
  "node-yarn": makeNodeStack("yarn", "yarn.lock", 3),
  "node-bun": makeNodeStack("bun", "bun.lockb", 4, { indicatorVariants: ["bun.lock"] }),
  "node-npm": makeNodeStack("npm", "package.json", 5),
  rust: {
    name: "Rust",
    indicator: "Cargo.toml",
    priority: 6,
    commands: {
      dev: "cargo run",
      build: "cargo build",
      test: "cargo test",
      lint: "cargo clippy",
      fmt: "cargo fmt",
      start: "cargo run --release",
      clean: "cargo clean",
      typecheck: "cargo check",
      check: "cargo check",
      bench: "cargo bench",
      docs: "cargo doc --open",
    },
    verifyBinary: "cargo",
  },
  go: {
    name: "Go",
    indicator: "go.mod",
    priority: 7,
    commands: {
      dev: "go run .",
      build: "go build ./...",
      test: "go test ./...",
      lint: "golangci-lint run",
      fmt: "go fmt ./...",
      start: "go run .",
      clean: "go clean",
      typecheck: "go vet ./...",
      check: "go vet ./...",
      e2e: "go test -tags=e2e ./...",
      bench: "go test -bench=. ./...",
      gen: "go generate ./...",
    },
    verifyBinary: "go",
  },
  "python-uv": {
    name: "Python/uv",
    indicator: "uv.lock",
    priority: 8,
    commands: {
      dev: "uv run",
      build: "uv build",
      test: "uv run pytest",
      lint: "uv run ruff check .",
      fmt: "uv run ruff format .",
      start: "uv run",
      clean: "rm -rf dist build *.egg-info",
      typecheck: "uv run mypy .",
      check: "uv run ruff check .",
      migrate: "uv run alembic upgrade head",
      e2e: "uv run pytest -m e2e",
      bench: "uv run pytest --benchmark-only",
      docs: "uv run mkdocs serve",
    },
    verifyBinary: "uv",
  },
  "python-pdm": {
    name: "Python/PDM",
    indicator: "pdm.lock",
    priority: 9,
    commands: {
      dev: "pdm run dev",
      build: "pdm build",
      test: "pdm run pytest",
      lint: "pdm run ruff check .",
      fmt: "pdm run ruff format .",
      clean: "rm -rf dist build *.egg-info",
      typecheck: "pdm run mypy .",
      check: "pdm run ruff check .",
      migrate: "pdm run migrate",
    },
    verifyBinary: "pdm",
  },
  "python-poetry": {
    name: "Python/Poetry",
    indicator: "poetry.lock",
    priority: 10,
    commands: {
      build: "poetry build",
      test: "poetry run pytest",
      lint: "poetry run ruff check .",
      fmt: "poetry run ruff format .",
      clean: "rm -rf dist build *.egg-info",
      typecheck: "poetry run mypy .",
      check: "poetry run ruff check .",
      migrate: "poetry run alembic upgrade head",
      e2e: "poetry run pytest -m e2e",
      docs: "poetry run mkdocs serve",
    },
    verifyBinary: "poetry",
  },
  "python-hatch": {
    name: "Python/Hatch",
    indicator: "pyproject.toml",
    priority: 11,
    commands: {
      dev: "hatch run dev",
      build: "hatch build",
      test: "hatch test",
      lint: "hatch run lint",
      fmt: "hatch run fmt",
      clean: "hatch clean",
      typecheck: "hatch run typecheck",
      check: "hatch run check",
    },
    verifyBinary: "hatch",
    checkIndicator: async (dir: string) => {
      try {
        const content = await Bun.file(`${dir}/pyproject.toml`).text();
        return content.includes("[tool.hatch");
      } catch {
        return false;
      }
    },
  },
  "python-pip": {
    name: "Python/pip",
    indicator: "setup.py",
    priority: 12,
    commands: {
      build: "pip install -e .",
      test: "pytest",
      lint: "ruff check .",
      fmt: "black .",
      clean: "rm -rf dist build *.egg-info",
      typecheck: "mypy .",
      check: "ruff check .",
    },
    verifyBinary: "python3",
  },
  gradle: {
    name: "Gradle",
    indicator: "gradlew",
    indicatorVariants: ["build.gradle", "build.gradle.kts"],
    priority: 13,
    commands: {
      build: "./gradlew assemble",
      test: "./gradlew test",
      check: "./gradlew check",
      lint: "./gradlew check",
      clean: "./gradlew clean",
      e2e: "./gradlew integrationTest",
      docs: "./gradlew javadoc",
    },
  },
  maven: {
    name: "Maven",
    indicator: "pom.xml",
    priority: 14,
    commands: {
      build: "mvn package -DskipTests",
      test: "mvn test",
      check: "mvn verify",
      lint: "mvn checkstyle:check",
      clean: "mvn clean",
      e2e: "mvn verify",
      docs: "mvn javadoc:javadoc",
    },
    verifyBinary: "mvn",
  },
  docker: {
    name: "Docker",
    indicator: "docker-compose.yml",
    priority: 15,
    commands: {
      dev: "docker compose up",
      build: "docker compose build",
      test: "docker compose run --rm test",
      start: "docker compose up -d",
      clean: "docker compose down -v",
      check: "docker compose config",
    },
    verifyBinary: "docker",
    indicatorVariants: ["docker-compose.yaml", "compose.yml", "compose.yaml"],
  },
};

/** Node package-manager stacks with their own lockfile, excluding npm — npm's
 * lockfile isn't an upgrade signal, npm is the fallback default that gets
 * upgraded *away from*, never upgraded *to*. Used by findLockfileAbove to
 * detect a monorepo's real package manager from an ancestor lockfile. */
export function nodeLockfileCandidates(): Array<{ file: string; stack: StackType }> {
  return Object.entries(STACK_DEFINITIONS)
    .filter(([stack]) => stack.startsWith("node-") && stack !== "node-npm")
    .flatMap(([stack, def]) =>
      [def.indicator, ...(def.indicatorVariants ?? [])].map((file) => ({
        file,
        stack: stack as StackType,
      })),
    );
}

/** Ascending by stack priority (Make → pnpm → … → Docker); doesn't mutate `items`. */
export function sortByPriority<T extends { stack: StackType }>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) => STACK_DEFINITIONS[a.stack].priority - STACK_DEFINITIONS[b.stack].priority,
  );
}

async function readPackageJsonScripts(dir: string): Promise<Record<string, string>> {
  try {
    const pkg = await Bun.file(`${dir}/package.json`).json();
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

async function readMakefileText(dir: string): Promise<string | null> {
  try {
    return await Bun.file(`${dir}/Makefile`).text();
  } catch {
    return null;
  }
}

/**
 * Returns a map of canonical CommandName → actual script name found in package.json.
 * If the canonical name exists directly, it maps to itself.
 * If only an alias exists, it maps to that alias (so the caller can build the right command).
 */
export async function checkPackageJsonScripts(
  dir: string,
  scripts: CommandName[],
): Promise<Map<CommandName, string>> {
  const available = new Map<CommandName, string>();
  const pkgScripts = await readPackageJsonScripts(dir);
  for (const cmdName of scripts) {
    if (pkgScripts[cmdName]) {
      available.set(cmdName, cmdName);
      continue;
    }
    const aliases = COMMAND_SCRIPT_ALIASES[cmdName];
    if (aliases) {
      for (const alias of aliases) {
        if (pkgScripts[alias]) {
          available.set(cmdName, alias);
          break;
        }
      }
    }
  }
  return available;
}

export async function checkMakefileTargets(
  dir: string,
  targets: CommandName[],
): Promise<Set<CommandName>> {
  const available = new Set<CommandName>();
  const content = await readMakefileText(dir);
  if (content === null) return available;
  for (const target of targets) {
    if (new RegExp(`^${target}:`, "m").test(content)) {
      available.add(target);
    }
  }
  return available;
}

/** All `scripts` entries in package.json, name → script body — not filtered to the catalog. */
export async function getAllPackageJsonScripts(dir: string): Promise<Record<string, string>> {
  return readPackageJsonScripts(dir);
}

/**
 * All Makefile targets, name → `make <name>` — not filtered to the catalog.
 * Anchored at column 0 so pattern rules (`%.o: %.c`), `.PHONY:`, and `:=` variable
 * assignments are naturally excluded by the charset/negative lookahead.
 */
export async function getAllMakefileTargets(dir: string): Promise<Record<string, string>> {
  const targets: Record<string, string> = {};
  const content = await readMakefileText(dir);
  if (content === null) return targets;
  for (const match of content.matchAll(/^([A-Za-z0-9_-]+):(?!=)/gm)) {
    const name = match[1]!;
    targets[name] = `make ${name}`;
  }
  return targets;
}
