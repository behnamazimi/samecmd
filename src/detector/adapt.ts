import { readdir } from "node:fs/promises";
import { COMMAND_CATALOG, STACK_DEFINITIONS, type CommandName, type StackType } from "./stacks";
import { shellQuote } from "../shell-quote";

type Commands = Partial<Record<CommandName, string>>;

export interface AdaptedCommands {
  commands: Commands;
  /** Commands left out because the project lacks what they need, e.g. `lint (ruff or flake8)`. */
  missing: string[];
}

/** One project directory, with its listing read up front so checks don't probe file by file. */
class ProjectFiles {
  private constructor(
    private readonly dir: string,
    readonly names: string[],
  ) {}

  static async open(dir: string): Promise<ProjectFiles> {
    try {
      return new ProjectFiles(dir, (await readdir(dir)).sort());
    } catch {
      return new ProjectFiles(dir, []);
    }
  }

  has(...names: string[]): boolean {
    return names.some((n) => this.names.includes(n));
  }

  async read(name: string): Promise<string> {
    try {
      return await Bun.file(`${this.dir}/${name}`).text();
    } catch {
      return "";
    }
  }

  async readAll(pattern: RegExp): Promise<string> {
    const names = this.names.filter((n) => pattern.test(n));
    return (await Promise.all(names.map((n) => this.read(n)))).join("\n");
  }

  sub(name: string): Promise<ProjectFiles> {
    return ProjectFiles.open(`${this.dir}/${name}`);
  }
}

type Adapter = (files: ProjectFiles, base: Commands) => Promise<AdaptedCommands>;

const stripHashComments = (text: string): string => text.replace(/#.*$/gm, "");

/** Maps script names a project defines onto the catalog, through the same aliases as package.json. */
function fromScripts(defined: Iterable<string>, run: (script: string) => string): Commands {
  const scripts = new Set(defined);
  const commands: Commands = {};
  for (const entry of COMMAND_CATALOG) {
    const aliases: readonly string[] = "aliases" in entry ? entry.aliases : [];
    const script = [entry.name, ...aliases].find((name) => scripts.has(name));
    if (script) commands[entry.name] = run(script);
  }
  return commands;
}

function without(commands: Commands, name: CommandName): Commands {
  const { [name]: _, ...rest } = commands;
  return rest;
}

function keysOf(value: unknown): string[] {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
}

function parseToml(text: string): Record<string, any> {
  try {
    return Bun.TOML.parse(text) as Record<string, any>;
  } catch {
    return {};
  }
}

// ─── Python ─────────────────────────────────────────────────────────────────

/** Files that configure a tool, and so show the project uses it. */
const PYTHON_TOOL_CONFIG: Record<string, string[]> = {
  pytest: ["pytest.ini", ".pytest.ini", "conftest.py"],
  ruff: ["ruff.toml", ".ruff.toml"],
  flake8: [".flake8"],
  mypy: ["mypy.ini", ".mypy.ini"],
  pyright: ["pyrightconfig.json"],
  alembic: ["alembic.ini"],
  mkdocs: ["mkdocs.yml", "mkdocs.yaml"],
};

/**
 * Python commands for the tools a project declares (as a dependency, a `[tool.x]` table,
 * or a config file). Lockfiles aren't read: they also list other packages' dependencies.
 */
function python(prefix: string): Adapter {
  const run = (cmd: string) => (prefix ? `${prefix} ${cmd}` : cmd);

  return async (files, base) => {
    const text = stripHashComments(
      [
        await files.readAll(
          /^(pyproject\.toml|setup\.py|setup\.cfg|tox\.ini|noxfile\.py|Pipfile|pytest\.ini|.*requirements.*\.(txt|in))$/,
        ),
        files.has("requirements")
          ? await (await files.sub("requirements")).readAll(/\.(txt|in)$/)
          : "",
      ].join("\n"),
    );
    const uses = (tool: string): boolean =>
      files.has(...(PYTHON_TOOL_CONFIG[tool] ?? [])) ||
      new RegExp(`(?:^[ \\t]*|["'\\[,]|tool\\.)${tool}(?=$|["'\\s\\],<>=~!;@.\\[-])`, "im").test(
        text,
      );

    const django = files.has("manage.py");
    const manage = run(`${prefix ? "python" : "python3"} manage.py`);
    // Without a wrapper, pytest comes from the user's environment, so an undeclared but
    // installed one still works for a project that has tests.
    const pytest =
      uses("pytest") || (!prefix && files.has("tests", "test") && Bun.which("pytest") !== null);

    const commands: Commands = { ...base };
    const missing: string[] = [];
    const add = (name: CommandName, needs: string | null, cmd: string | false) => {
      if (cmd) commands[name] ??= cmd;
      else if (needs && !commands[name]) missing.push(`${name} (${needs})`);
    };

    const lint = uses("ruff") ? run("ruff check .") : uses("flake8") && run("flake8");
    add("dev", null, django && `${manage} runserver`);
    add("test", "pytest", pytest ? run("pytest") : django && `${manage} test`);
    add("lint", "ruff or flake8", lint);
    add("check", null, lint);
    add(
      "fmt",
      "black or ruff",
      uses("black") ? run("black .") : uses("ruff") && run("ruff format ."),
    );
    add(
      "typecheck",
      "mypy or pyright",
      uses("mypy") ? run("mypy .") : uses("pyright") && run("pyright"),
    );
    add(
      "migrate",
      null,
      uses("alembic") ? run("alembic upgrade head") : django && `${manage} migrate`,
    );
    add("e2e", null, pytest && /\be2e\b/.test(text) && run("pytest -m e2e"));
    add("bench", null, uses("pytest-benchmark") && run("pytest --benchmark-only"));
    add("docs", null, uses("mkdocs") && run("mkdocs serve"));
    return { commands, missing };
  };
}

const pdm: Adapter = async (files, base) => {
  const { tool } = parseToml(await files.read("pyproject.toml"));
  const scripts = fromScripts(keysOf(tool?.pdm?.scripts), (name) => `pdm run ${name}`);
  return python("pdm run")(files, { ...base, ...scripts });
};

const hatch: Adapter = async (files, base) => {
  const inPyproject = parseToml(await files.read("pyproject.toml")).tool?.hatch?.envs;
  const inHatchToml = parseToml(await files.read("hatch.toml")).envs;
  const scripts = [inPyproject, inHatchToml].flatMap((envs) => keysOf(envs?.default?.scripts));
  return {
    commands: { ...base, ...fromScripts(scripts, (name) => `hatch run ${name}`) },
    missing: [],
  };
};

// ─── Ruby ───────────────────────────────────────────────────────────────────

function ruby(rails: boolean): Adapter {
  return async (files, base) => {
    const text = stripHashComments(await files.readAll(/^Gemfile$|\.gemspec$/));
    // Prefix match, so `rspec-rails` and `rubocop-rails-omakase` count.
    const uses = (gem: string) => new RegExp(`["']${gem}(?:-[\\w-]+)?["']`).test(text);
    const commands: Commands = { ...base };
    const missing: string[] = [];

    if (uses("rspec")) commands.test = "bundle exec rspec";
    else if (rails) commands.test = "bin/rails test";
    else if (/TestTask|task\s*\(?\s*:?["']?test\b/.test(await files.read("Rakefile")))
      commands.test = "bundle exec rake test";
    else missing.push("test (rspec or a Rakefile test task)");

    if (uses("rubocop")) {
      commands.lint = "bundle exec rubocop";
      commands.fmt = "bundle exec rubocop -a";
    } else if (uses("standard")) {
      commands.lint = "bundle exec standardrb";
      commands.fmt = "bundle exec standardrb --fix";
    } else missing.push("lint and fmt (rubocop or standard)");

    if (rails && (await files.sub("bin")).has("dev")) commands.dev = "bin/dev";
    return { commands, missing };
  };
}

// ─── PHP ────────────────────────────────────────────────────────────────────

async function readJson(files: ProjectFiles, name: string): Promise<Record<string, any>> {
  try {
    const parsed = Bun.JSONC.parse(await files.read(name));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : {};
  } catch {
    return {};
  }
}

/** composer.json scripts, minus the `pre-…`/`post-…` hooks Composer runs itself. */
function composerScripts(json: Record<string, any>): Record<string, unknown> {
  return Object.fromEntries(
    keysOf(json.scripts)
      .filter((name) => !/^(pre|post)-/.test(name))
      .map((name) => [name, json.scripts[name]]),
  );
}

const php: Adapter = async (files, base) => {
  const json = await readJson(files, "composer.json");
  const packages = new Set([...keysOf(json.require), ...keysOf(json["require-dev"])]);
  const tools: Commands = {};
  if (packages.has("pestphp/pest")) tools.test = "vendor/bin/pest";
  else if (packages.has("phpunit/phpunit")) tools.test = "vendor/bin/phpunit";
  if (packages.has("laravel/pint")) {
    tools.lint = "vendor/bin/pint --test";
    tools.fmt = "vendor/bin/pint";
  } else if (packages.has("friendsofphp/php-cs-fixer")) {
    tools.lint = "vendor/bin/php-cs-fixer fix --dry-run --diff";
    tools.fmt = "vendor/bin/php-cs-fixer fix";
  } else if (packages.has("squizlabs/php_codesniffer")) {
    tools.lint = "vendor/bin/phpcs";
    tools.fmt = "vendor/bin/phpcbf";
  }
  if (packages.has("phpstan/phpstan") || packages.has("larastan/larastan"))
    tools.typecheck = "vendor/bin/phpstan analyse";
  else if (packages.has("vimeo/psalm")) tools.typecheck = "vendor/bin/psalm";

  const commands: Commands = {
    ...tools,
    ...base,
    ...fromScripts(Object.keys(composerScripts(json)), (name) => `composer run ${name}`),
  };
  const missing: string[] = [];
  if (!commands.test) missing.push("test (phpunit, pest or a composer script)");
  if (!commands.lint) missing.push("lint (pint, php-cs-fixer, phpcs or a composer script)");
  return { commands, missing };
};

// ─── Deno ───────────────────────────────────────────────────────────────────

const denoConfigName = (files: ProjectFiles): string =>
  files.has("deno.json") ? "deno.json" : "deno.jsonc";

const deno: Adapter = async (files, base) => {
  const { tasks } = await readJson(files, denoConfigName(files));
  return {
    commands: { ...base, ...fromScripts(keysOf(tasks), (name) => `deno task ${name}`) },
    missing: [],
  };
};

/** Every script a composer.json or deno.json defines, for `expose_scripts`. */
export async function readJsonScripts(
  stack: StackType,
  dir: string,
): Promise<{ file: string; entries: Record<string, string>; runner: string } | null> {
  const files = await ProjectFiles.open(dir);
  const isPhp = stack === "php" || stack === "laravel";
  if (!isPhp && stack !== "deno") return null;
  const file = isPhp ? "composer.json" : denoConfigName(files);
  const json = await readJson(files, file);
  const scripts = isPhp ? composerScripts(json) : (json.tasks ?? {});
  return {
    file,
    runner: isPhp ? "composer run" : "deno task",
    entries: Object.fromEntries(
      keysOf(scripts).map((name) => {
        const body = scripts[name];
        return [name, typeof body === "string" ? body : JSON.stringify(body)];
      }),
    ),
  };
}

// ─── .NET ───────────────────────────────────────────────────────────────────

const dotnet: Adapter = async (files, base) => {
  const solutions = files.names.filter((n) => /\.slnx?$/.test(n));
  const projects = files.names.filter((n) => /\.(cs|fs|vb)proj$/.test(n));

  // With several candidates in one folder, dotnet refuses to choose: name the solution.
  let target = "";
  if (solutions.length + projects.length > 1) {
    if (solutions.length !== 1)
      return { commands: {}, missing: ["every command (a single solution or project file)"] };
    target = ` ${shellQuote(solutions[0]!)}`;
  }
  const commands: Commands = {};
  for (const [name, cmd] of Object.entries(base) as Array<[CommandName, string]>) {
    commands[name] = cmd.replace(/^(dotnet \w+)/, (verb) => verb + target);
  }

  const runnable =
    projects.length === 1 &&
    /<OutputType>\s*(Win)?Exe\s*<|Sdk="Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)\b/i.test(
      await files.read(projects[0]!),
    );
  if (!runnable) return { commands, missing: ["dev and start (one runnable project here)"] };
  return {
    commands: { ...commands, dev: "dotnet run", start: "dotnet run -c Release" },
    missing: [],
  };
};

// ─── Compiled and container stacks ──────────────────────────────────────────

/** `go run` needs a main package: the module root, or the only one under cmd/. */
const go: Adapter = async (files, base) => {
  const isMain = async (dir: ProjectFiles): Promise<boolean> => {
    for (const name of dir.names) {
      if (!name.endsWith(".go") || name.endsWith("_test.go")) continue;
      const text = await dir.read(name);
      if (/^package main\b/m.test(text) && !/^\/\/go:build ignore\b/m.test(text)) return true;
    }
    return false;
  };
  if (await isMain(files)) return { commands: base, missing: [] };

  const mains: string[] = [];
  if (files.has("cmd")) {
    const cmd = await files.sub("cmd");
    if (await isMain(cmd)) mains.push("./cmd");
    for (const name of cmd.names)
      if (await isMain(await cmd.sub(name))) mains.push(`./cmd/${name}`);
  }
  if (mains.length === 1) {
    const run = `go run ${shellQuote(mains[0]!)}`;
    return { commands: { ...base, dev: run, start: run }, missing: [] };
  }
  return {
    commands: without(without(base, "dev"), "start"),
    missing: ["dev and start (a single main package)"],
  };
};

/** A library crate has nothing for `cargo run`. Workspaces are left alone: cargo decides there. */
const rust: Adapter = async (files, base) => {
  const manifest = stripHashComments(await files.read("Cargo.toml"));
  const src = await files.sub("src");
  const library =
    /^\s*\[package\]/m.test(manifest) &&
    !/^\s*\[workspace\]/m.test(manifest) &&
    !/^\s*\[\[bin\]\]/m.test(manifest) &&
    src.has("lib.rs") &&
    !src.has("main.rs", "bin");
  if (!library) return { commands: base, missing: [] };
  return {
    commands: without(without(base, "dev"), "start"),
    missing: ["dev and start (a binary target)"],
  };
};

const gradle: Adapter = async (files, base) => {
  const commands: Commands = {};
  const wrapper = files.has("gradlew");
  if (!wrapper && !Bun.which("gradle"))
    return { commands, missing: ["every command (a gradlew wrapper, or gradle installed)"] };
  for (const [name, cmd] of Object.entries(base) as Array<[CommandName, string]>) {
    commands[name] = wrapper ? cmd : cmd.replace("./gradlew", "gradle");
  }
  if (/\bintegrationTest\b/.test(await files.readAll(/^build\.gradle(\.kts)?$/)))
    return { commands, missing: [] };
  return { commands: without(commands, "e2e"), missing: ["e2e (an integrationTest task)"] };
};

const maven: Adapter = async (files, base) => {
  const pom = await files.read("pom.xml");
  let commands = base;
  const missing: string[] = [];
  if (!pom.includes("maven-checkstyle-plugin")) {
    commands = without(commands, "lint");
    missing.push("lint (maven-checkstyle-plugin)");
  }
  if (!pom.includes("maven-failsafe-plugin")) {
    commands = without(commands, "e2e");
    missing.push("e2e (maven-failsafe-plugin)");
  }
  return { commands, missing };
};

const docker: Adapter = async (files, base) => {
  const { indicator, indicatorVariants = [] } = STACK_DEFINITIONS.docker;
  const name = [indicator, ...indicatorVariants].find((n) => files.has(n));
  let services: string[] = [];
  try {
    const compose = Bun.YAML.parse(await files.read(name ?? indicator)) as { services?: unknown };
    services = keysOf(compose?.services);
  } catch {
    // Unreadable compose file: treat it as having no `test` service.
  }
  if (services.includes("test")) return { commands: base, missing: [] };
  return { commands: without(base, "test"), missing: ["test (a `test` service)"] };
};

/** Stacks whose commands depend on what the project contains; the rest use their table as is. */
const ADAPTERS: Partial<Record<StackType, Adapter>> = {
  rails: ruby(true),
  laravel: php,
  deno,
  rust,
  go,
  "python-uv": python("uv run"),
  "python-pdm": pdm,
  "python-poetry": python("poetry run"),
  "python-hatch": hatch,
  "python-pip": python(""),
  "python-pyproject": python(""),
  ruby: ruby(false),
  php,
  dotnet,
  gradle,
  maven,
  docker,
};

/** The stack's commands that can work in this project, so a guess never names a tool it doesn't use. */
export async function adaptCommands(stack: StackType, dir: string): Promise<AdaptedCommands> {
  const base = STACK_DEFINITIONS[stack].commands;
  const adapter = ADAPTERS[stack];
  return adapter ? adapter(await ProjectFiles.open(dir), base) : { commands: base, missing: [] };
}
