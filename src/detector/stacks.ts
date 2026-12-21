import { readdir } from "node:fs/promises";

export type StackType =
  | "make"
  | "just"
  | "task"
  | "rails"
  | "laravel"
  | "node-pnpm"
  | "node-yarn"
  | "node-bun"
  | "node-npm"
  | "deno"
  | "rust"
  | "go"
  | "python-uv"
  | "python-pdm"
  | "python-poetry"
  | "python-hatch"
  | "python-pip"
  | "python-pyproject"
  | "ruby"
  | "php"
  | "dotnet"
  | "gradle"
  | "maven"
  | "docker";

interface CommandSpec {
  name: string;
  sortOrder: number;
  aliases?: string[];
}

export const COMMAND_CATALOG = [
  // Not `install`: that is a real command (/usr/bin/install).
  { name: "deps", sortOrder: 0 },
  { name: "dev", sortOrder: 1, aliases: ["serve", "develop"] },
  { name: "build", sortOrder: 2, aliases: ["compile", "bundle"] },
  { name: "gen", sortOrder: 3, aliases: ["generate", "codegen", "graphql:codegen", "proto"] },
  { name: "test", sortOrder: 4, aliases: ["vitest", "jest", "test:unit", "test:run"] },
  {
    name: "e2e",
    sortOrder: 5,
    aliases: ["test:e2e", "test:integration", "cypress", "playwright", "e2e:run"],
  },
  { name: "bench", sortOrder: 6, aliases: ["benchmark", "bench:run", "perf"] },
  { name: "lint", sortOrder: 7, aliases: ["eslint", "biome:check", "lint:check", "biome"] },
  {
    name: "fmt",
    sortOrder: 8,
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
  { name: "format", sortOrder: 9 },
  { name: "prettier", sortOrder: 10 },
  {
    name: "typecheck",
    sortOrder: 11,
    aliases: ["check-types", "type-check", "tsc", "types", "type:check"],
  },
  { name: "check-types", sortOrder: 12 },
  { name: "check", sortOrder: 13 },
  { name: "start", sortOrder: 14, aliases: ["preview"] },
  { name: "clean", sortOrder: 15 },
  {
    name: "migrate",
    sortOrder: 16,
    aliases: ["db:migrate", "migration", "db:up", "migrate:run", "prisma:migrate"],
  },
  { name: "seed", sortOrder: 17, aliases: ["db:seed", "seed:run", "seed:data", "prisma:seed"] },
  { name: "storybook", sortOrder: 18 },
  { name: "storybook-build", sortOrder: 19 },
  { name: "analyze", sortOrder: 20 },
  { name: "depcheck", sortOrder: 21 },
  { name: "docs", sortOrder: 22, aliases: ["docs:dev", "docs:build", "typedoc", "jsdoc"] },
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
  /** For stacks whose indicator has no fixed name (`MyApp.csproj`). */
  indicatorPattern?: RegExp;
  /** App frameworks that often sit next to a package.json for assets: commands they lack come from it. */
  fillsGaps?: boolean;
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

function makeTaskRunnerStack(
  name: string,
  binary: "make" | "just" | "task",
  indicator: string,
  priority: number,
  indicatorVariants: string[],
): StackDefinition {
  return {
    name,
    indicator,
    indicatorVariants,
    priority,
    commands: Object.fromEntries(
      COMMAND_CATALOG.map((c) => [c.name, `${binary} ${c.name}`]),
    ) as Partial<Record<CommandName, string>>,
    verifyBinary: binary,
  };
}

/** Taskfile names in Task's own lookup order. */
const TASKFILE_NAMES = [
  "Taskfile.yml",
  "taskfile.yml",
  "Taskfile.yaml",
  "taskfile.yaml",
  "Taskfile.dist.yml",
  "taskfile.dist.yml",
  "Taskfile.dist.yaml",
  "taskfile.dist.yaml",
];

const isRails = (dir: string) => Bun.file(`${dir}/bin/rails`).exists();
const isLaravel = (dir: string) => Bun.file(`${dir}/artisan`).exists();

export const STACK_DEFINITIONS: Record<StackType, StackDefinition> = {
  make: makeTaskRunnerStack("Make", "make", "Makefile", 1, ["GNUmakefile", "makefile"]),
  just: makeTaskRunnerStack("just", "just", "justfile", 2, ["Justfile", ".justfile"]),
  task: makeTaskRunnerStack("Task", "task", "Taskfile.yml", 3, TASKFILE_NAMES.slice(1)),
  // Rails and Laravel apps outrank Node, whose package.json there only builds assets. Plain
  // Ruby and PHP rank below it: a React Native app has a Gemfile too, just for CocoaPods.
  rails: {
    name: "Ruby/Rails",
    indicator: "Gemfile",
    priority: 4,
    commands: {
      deps: "bundle install",
      dev: "bin/rails server",
      migrate: "bin/rails db:migrate",
      seed: "bin/rails db:seed",
    },
    verifyBinary: "bundle",
    checkIndicator: isRails,
    fillsGaps: true,
  },
  laravel: {
    name: "PHP/Laravel",
    indicator: "composer.json",
    priority: 5,
    commands: {
      deps: "composer install",
      dev: "php artisan serve",
      test: "php artisan test",
      migrate: "php artisan migrate",
      seed: "php artisan db:seed",
    },
    verifyBinary: "composer",
    checkIndicator: isLaravel,
    fillsGaps: true,
  },
  "node-pnpm": makeNodeStack("pnpm", "pnpm-lock.yaml", 6),
  "node-yarn": makeNodeStack("yarn", "yarn.lock", 7),
  "node-bun": makeNodeStack("bun", "bun.lockb", 8, { indicatorVariants: ["bun.lock"] }),
  "node-npm": makeNodeStack("npm", "package.json", 9),
  deno: {
    name: "Deno",
    indicator: "deno.json",
    indicatorVariants: ["deno.jsonc"],
    priority: 10,
    commands: {
      deps: "deno install",
      test: "deno test",
      lint: "deno lint",
      fmt: "deno fmt",
      typecheck: "deno check .",
      bench: "deno bench",
    },
    verifyBinary: "deno",
  },
  rust: {
    name: "Rust",
    indicator: "Cargo.toml",
    priority: 11,
    commands: {
      deps: "cargo fetch",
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
    priority: 12,
    commands: {
      deps: "go mod download",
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
    priority: 13,
    // Tool commands (test, lint, fmt, …) depend on what the project declares: see adapt.ts.
    // No dev/start: a bare `uv run` needs a command, and there's no common one to default to.
    commands: {
      deps: "uv sync",
      build: "uv build",
      clean: "rm -rf dist build *.egg-info",
    },
    verifyBinary: "uv",
  },
  "python-pdm": {
    name: "Python/PDM",
    indicator: "pdm.lock",
    priority: 14,
    commands: {
      deps: "pdm install",
      build: "pdm build",
      clean: "rm -rf dist build *.egg-info",
    },
    verifyBinary: "pdm",
  },
  "python-poetry": {
    name: "Python/Poetry",
    indicator: "poetry.lock",
    priority: 15,
    commands: {
      deps: "poetry install",
      build: "poetry build",
      clean: "rm -rf dist build *.egg-info",
    },
    verifyBinary: "poetry",
  },
  "python-hatch": {
    name: "Python/Hatch",
    indicator: "pyproject.toml",
    priority: 16,
    commands: {
      build: "hatch build",
      test: "hatch test",
      lint: "hatch fmt --check",
      fmt: "hatch fmt",
      clean: "hatch clean",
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
    priority: 17,
    commands: {
      deps: "python3 -m pip install -e .",
      build: "pip install -e .",
      clean: "rm -rf dist build *.egg-info",
    },
    verifyBinary: "python3",
  },
  "python-pyproject": {
    name: "Python/pyproject",
    indicator: "pyproject.toml",
    priority: 18,
    // Same as setup.py minus `build`: `pip install -e .` isn't a build, and backends differ.
    commands: {
      deps: "python3 -m pip install -e .",
      clean: "rm -rf dist build *.egg-info",
    },
    verifyBinary: "python3",
    // Hatch projects (same indicator, priority 16) get the Hatch stack instead.
    checkIndicator: async (dir: string) => {
      try {
        return !(await Bun.file(`${dir}/pyproject.toml`).text()).includes("[tool.hatch");
      } catch {
        return false;
      }
    },
  },
  ruby: {
    name: "Ruby",
    indicator: "Gemfile",
    priority: 19,
    commands: { deps: "bundle install" },
    verifyBinary: "bundle",
    checkIndicator: async (dir) => !(await isRails(dir)),
  },
  php: {
    name: "PHP",
    indicator: "composer.json",
    priority: 20,
    commands: { deps: "composer install" },
    verifyBinary: "composer",
    checkIndicator: async (dir) => !(await isLaravel(dir)),
  },
  dotnet: {
    name: ".NET",
    indicator: "*.csproj",
    indicatorPattern: /\.(slnx?|(cs|fs|vb)proj)$/,
    priority: 21,
    // dev/start need a runnable project: see adapt.ts.
    commands: {
      deps: "dotnet restore",
      build: "dotnet build",
      test: "dotnet test",
      lint: "dotnet format --verify-no-changes",
      fmt: "dotnet format",
      clean: "dotnet clean",
    },
    verifyBinary: "dotnet",
  },
  gradle: {
    name: "Gradle",
    indicator: "gradlew",
    indicatorVariants: ["build.gradle", "build.gradle.kts"],
    priority: 22,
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
    priority: 23,
    commands: {
      deps: "mvn dependency:resolve",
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
    priority: 24,
    commands: {
      dev: "docker compose up",
      build: "docker compose build",
      test: "docker compose run --rm test",
      start: "docker compose up -d",
      // No `-v`: removing named volumes would wipe database data on a casual `clean`.
      clean: "docker compose down",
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

/**
 * Explicit target names, in file order. A target line starts at column 0 and may
 * declare several targets (`build test: deps`); `.PHONY:`, pattern rules (`%.o:`),
 * and `:=` / `::=` assignments don't match. Double-colon rules (`lint::`) do.
 */
export function parseMakefileTargets(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(
    /^([A-Za-z0-9_-]+(?:[ \t]+[A-Za-z0-9_-]+)*)[ \t]*::?(?![:=])/gm,
  )) {
    for (const name of match[1]!.split(/[ \t]+/)) if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Public recipe and alias names in a justfile, in file order. `_name` and `[private]`
 * recipes are skipped, as `just --list` does. Parameter defaults may contain colons
 * inside quotes (`serve addr="0.0.0.0:80":`); `:=` assignments don't match.
 * Recipes from `import` and `mod` files aren't seen.
 */
export function parseJustfileRecipes(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /^((?:\[.*\][ \t]*\r?\n)*)(?:alias[ \t]+([A-Za-z][\w-]*)[ \t]*:=|@?([A-Za-z][\w-]*)(?:[ \t]+(?:[^:'"`#\r\n]|'[^'\n]*'|"(?:\\.|[^"\\\n])*"|`[^`\n]*`)*)?:(?!=))/gm,
  )) {
    if (/[[,]\s*private\s*[\],]/.test(match[1]!)) continue;
    names.add((match[2] ?? match[3])!);
  }
  return [...names];
}

/**
 * Public task names and aliases in a Taskfile, in file order. `internal: true` tasks
 * can't be run from the command line and wildcard names (`start:*`) need a value, so
 * both are skipped. Tasks from `includes` aren't seen.
 */
export function parseTaskfileTasks(text: string): string[] {
  let tasks: unknown;
  try {
    tasks = (Bun.YAML.parse(text) as { tasks?: unknown } | null)?.tasks;
  } catch {
    return [];
  }
  if (!tasks || typeof tasks !== "object" || Array.isArray(tasks)) return [];
  const names = new Set<string>();
  for (const [name, task] of Object.entries(tasks)) {
    if (task?.internal === true) continue;
    const aliases = Array.isArray(task?.aliases) ? task.aliases.map(String) : [];
    for (const n of [name, ...aliases]) if (!n.includes("*")) names.add(n);
  }
  return [...names];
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

/** All `scripts` entries in package.json, name → script body — not filtered to the catalog. */
export async function getAllPackageJsonScripts(dir: string): Promise<Record<string, string>> {
  return readPackageJsonScripts(dir);
}

interface TaskRunnerSpec {
  /** File names in the tool's own lookup order. */
  files: string[];
  /** What the tool calls an entry in its file. */
  noun: string;
  parse: (text: string) => string[];
}

/** Stacks whose commands are whatever the project's own task file defines. */
export const TASK_RUNNERS = {
  make: {
    files: ["GNUmakefile", "makefile", "Makefile"],
    noun: "target",
    parse: parseMakefileTargets,
  },
  just: {
    files: ["justfile", "Justfile", ".justfile"],
    noun: "recipe",
    parse: parseJustfileRecipes,
  },
  task: {
    files: TASKFILE_NAMES,
    noun: "task",
    parse: parseTaskfileTasks,
  },
} satisfies Partial<Record<StackType, TaskRunnerSpec>>;

export type TaskRunner = keyof typeof TASK_RUNNERS;

export function isTaskRunner(stack: StackType): stack is TaskRunner {
  return stack in TASK_RUNNERS;
}

/**
 * The task file `runner` would read in `dir`, with its text. Matched against the real
 * directory listing so a case-insensitive filesystem reports the file's actual name.
 */
export async function readTaskFile(
  runner: TaskRunner,
  dir: string,
): Promise<{ path: string; text: string } | null> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  const name = TASK_RUNNERS[runner].files.find((n) => entries.includes(n));
  if (!name) return null;
  try {
    const path = `${dir}/${name}`;
    return { path, text: await Bun.file(path).text() };
  } catch {
    return null;
  }
}

export async function checkTaskFileTargets(
  runner: TaskRunner,
  dir: string,
  targets: CommandName[],
): Promise<Set<CommandName>> {
  const file = await readTaskFile(runner, dir);
  if (!file) return new Set();
  const defined = new Set(TASK_RUNNERS[runner].parse(file.text));
  return new Set(targets.filter((t) => defined.has(t)));
}

/** All entries in a task file, name → `<runner> <name>` — not filtered to the catalog. */
export function taskFileTargetMap(runner: TaskRunner, text: string): Record<string, string> {
  return Object.fromEntries(
    TASK_RUNNERS[runner].parse(text).map((name) => [name, `${runner} ${name}`]),
  );
}
