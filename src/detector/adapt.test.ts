import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { adaptCommands } from "./adapt";
import { detectProject } from "./index";
import { resolveProject } from "../project/resolve";
import type { StackType } from "./stacks";

let dir: string;
let which: Mock<typeof Bun.which>;
let installed: (bin: string) => boolean;

beforeEach(async () => {
  dir = realpathSync(await mkdtemp(join(tmpdir(), "samecmd-adapt-")));
  installed = () => true;
  which = spyOn(Bun, "which").mockImplementation((bin) => (installed(bin) ? `/bin/${bin}` : null));
});

afterEach(async () => {
  which.mockRestore();
  await rm(dir, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
}

async function adapt(stack: StackType, files: Record<string, string>) {
  await project(files);
  return adaptCommands(stack, dir);
}

async function detected(path = dir): Promise<Record<string, string>> {
  return Object.fromEntries((await detectProject(path)).commands.map((c) => [c.name, c.cmd]));
}

const example = (name: string) => resolve(__dirname, "../../examples", name);

describe("Python", () => {
  test("only declared tools become commands, and the rest are explained", async () => {
    const { commands, missing } = await adapt("python-uv", {
      "pyproject.toml": '[dependency-groups]\ndev = ["pytest-cov>=5", "ruff", "black==24"]\n',
    });
    expect(commands).toEqual({
      deps: "uv sync",
      build: "uv build",
      clean: "rm -rf dist build *.egg-info",
      test: "uv run pytest",
      lint: "uv run ruff check .",
      check: "uv run ruff check .",
      fmt: "uv run black .",
    });
    expect(missing).toEqual(["typecheck (mypy or pyright)"]);
  });

  test("commented-out, transitive and prose mentions don't count", async () => {
    const { commands } = await adapt("python-poetry", {
      "pyproject.toml": '[tool.poetry]\ndescription = "a pytest and ruff helper"\n# mypy = "^1"\n',
      "poetry.lock": '[[package]]\nname = "black"\n',
    });
    expect(Object.keys(commands).sort()).toEqual(["build", "clean", "deps"]);
  });

  test("poetry tables, tool tables, requirements files and config files all count", async () => {
    const { commands } = await adapt("python-poetry", {
      "pyproject.toml": '[tool.poetry.group.dev.dependencies]\nflake8 = "^7"\n[tool.mypy]\n',
      "requirements/dev.txt": "black\n",
      "conftest.py": "",
      "alembic.ini": "",
    });
    expect(commands).toMatchObject({
      test: "poetry run pytest",
      lint: "poetry run flake8",
      typecheck: "poetry run mypy .",
      fmt: "poetry run black .",
      migrate: "poetry run alembic upgrade head",
    });
  });

  test("without a wrapper, installed pytest runs a project that has tests", async () => {
    const files = { "setup.py": "setup()", "tests/test_a.py": "" };
    expect((await adapt("python-pip", files)).commands.test).toBe("pytest");
    installed = (bin) => bin !== "pytest";
    expect((await adapt("python-pip", files)).commands.test).toBeUndefined();
  });

  test("Django's manage.py provides dev, test and migrate", async () => {
    const { commands } = await adapt("python-uv", { "manage.py": "", "pyproject.toml": "" });
    expect(commands).toMatchObject({
      dev: "uv run python manage.py runserver",
      test: "uv run python manage.py test",
      migrate: "uv run python manage.py migrate",
    });
  });

  test("PDM and Hatch run the scripts a project defines", async () => {
    const pdm = await adapt("python-pdm", {
      "pyproject.toml": '[tool.pdm.scripts]\nserve = "x"\ntest = "tox"\n',
    });
    expect(pdm.commands).toMatchObject({ dev: "pdm run serve", test: "pdm run test" });
    const hatch = await adapt("python-hatch", {
      "pyproject.toml": '[tool.hatch.envs.default.scripts]\nlint = "x"\n',
    });
    expect(hatch.commands).toMatchObject({ lint: "hatch run lint", fmt: "hatch fmt" });
    expect(hatch.commands.dev).toBeUndefined();
  });
});

describe("compiled and container stacks", () => {
  test("Go runs the root main package, else the only one under cmd/", async () => {
    await project({ "go.mod": "module x", "lib.go": "package x\n" });
    expect((await adaptCommands("go", dir)).commands.dev).toBeUndefined();
    await project({ "cmd/api server/main.go": "package main\n" });
    expect((await adaptCommands("go", dir)).commands.dev).toBe("go run './cmd/api server'");
    await project({ "cmd/worker/main.go": "package main\n" });
    expect((await adaptCommands("go", dir)).commands.dev).toBeUndefined();
    await project({ "main.go": "package main\n" });
    expect((await adaptCommands("go", dir)).commands.dev).toBe("go run .");
  });

  test("a Rust library has no dev; binaries and workspaces keep it", async () => {
    await project({ "Cargo.toml": '[package]\nname = "x"\n', "src/lib.rs": "" });
    expect((await adaptCommands("rust", dir)).commands.dev).toBeUndefined();
    await project({ "src/main.rs": "" });
    expect((await adaptCommands("rust", dir)).commands.dev).toBe("cargo run");
  });

  test("Gradle without a wrapper uses the installed gradle; e2e needs its task", async () => {
    const { commands } = await adapt("gradle", { "build.gradle": "" });
    expect(commands.build).toBe("gradle assemble");
    expect(commands.e2e).toBeUndefined();
    await project({ gradlew: "", "build.gradle": "tasks.register('integrationTest')" });
    expect((await adaptCommands("gradle", dir)).commands.e2e).toBe("./gradlew integrationTest");
  });

  test("Maven's lint and e2e need their plugins", async () => {
    const { commands } = await adapt("maven", { "pom.xml": "maven-failsafe-plugin" });
    expect(commands.e2e).toBe("mvn verify");
    expect(commands.lint).toBeUndefined();
  });

  test("Docker's test needs a `test` service", async () => {
    await project({ "compose.yaml": "services:\n  web:\n    image: x\n" });
    expect((await adaptCommands("docker", dir)).commands.test).toBeUndefined();
    await project({ "compose.yaml": "services:\n  test:\n    image: x\n" });
    expect((await adaptCommands("docker", dir)).commands.test).toBeDefined();
  });
});

describe("Ruby and PHP", () => {
  test("rails-project: Rails first, assets from package.json, declared tools only", async () => {
    expect(await detected(example("rails-project"))).toEqual({
      deps: "bundle install",
      dev: "bin/rails server",
      build: "npm run build",
      test: "bin/rails test",
      lint: "bundle exec rubocop",
      fmt: "bundle exec rubocop -a",
      migrate: "bin/rails db:migrate",
      seed: "bin/rails db:seed",
    });
  });

  test("laravel-project: composer scripts beat artisan and package.json", async () => {
    expect(await detected(example("laravel-project"))).toEqual({
      deps: "composer install",
      dev: "composer run dev",
      build: "npm run build",
      test: "php artisan test",
      lint: "vendor/bin/pint --test",
      fmt: "vendor/bin/pint",
      migrate: "php artisan migrate",
      seed: "php artisan db:seed",
    });
  });

  test("a Gemfile next to package.json (React Native) leaves Node in charge", async () => {
    await project({ Gemfile: 'gem "cocoapods"', "package.json": '{"scripts":{"start":"x"}}' });
    expect(await detected()).toEqual({ deps: "npm install", start: "npm start" });
  });

  test("a gem with a Rakefile and a PHP library use what they declare", async () => {
    const gem = await adapt("ruby", {
      Gemfile: "gemspec",
      Rakefile: "Rake::TestTask.new(:test)",
      "x.gemspec": 's.add_development_dependency "standard"',
    });
    expect(gem.commands.test).toBe("bundle exec rake test");
    expect(gem.commands.lint).toBe("bundle exec standardrb");
    const lib = await adapt("php", {
      "composer.json": '{"require-dev":{"pestphp/pest":"*","phpstan/phpstan":"*"}}',
    });
    expect(lib.commands.test).toBe("vendor/bin/pest");
    expect(lib.commands.typecheck).toBe("vendor/bin/phpstan analyse");
  });
});

describe("Deno and .NET", () => {
  test("deno-project: tasks beat Deno's own commands", async () => {
    expect(await detected(example("deno-project"))).toEqual({
      deps: "deno install",
      dev: "deno task dev",
      test: "deno task test",
      bench: "deno bench",
      lint: "deno lint",
      fmt: "deno fmt",
      typecheck: "deno check .",
    });
  });

  test("dotnet-project: found by extension, from a subfolder too", async () => {
    const commands = await detected(example("dotnet-project"));
    expect(commands).toMatchObject({ dev: "dotnet run", build: "dotnet build" });
    await project({ "My App.csproj": "<Project/>", "src/a.cs": "" });
    expect((await detectProject(join(dir, "src"))).projectRoot).toBe(dir);
    expect((await detected()).dev).toBeUndefined();
  });

  test("a solution next to a project is named, and quoted for the shell", async () => {
    await project({ "It's.sln": "", "App.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web">' });
    const commands = await detected();
    expect(commands.test).toBe("dotnet test 'It'\\''s.sln'");
    expect(commands.lint).toBe("dotnet format 'It'\\''s.sln' --verify-no-changes");
    expect(commands.dev).toBe("dotnet run");
    await project({ "Other.sln": "" });
    expect(await detected()).toEqual({});
  });
});

test("expose_scripts lists composer scripts and Deno tasks, without Composer's hooks", async () => {
  await project({
    "composer.json": '{"scripts":{"release":["a","b"],"post-install-cmd":"x","test":"y"}}',
  });
  const php = await resolveProject(dir, { scriptsEnabled: true, includeDistrusted: true });
  const custom = php.commands.filter((c) => c.origin === "script");
  expect(custom.map((c) => [c.name, c.cmd, c.body])).toEqual([
    ["release", "composer run release", '["a","b"]'],
  ]);
});
