# samecmd

[![Checks](https://img.shields.io/github/actions/workflow/status/behnamazimi/samecmd/checks.yml?branch=main&label=checks)](https://github.com/behnamazimi/samecmd/actions/workflows/checks.yml)
[![Latest release](https://img.shields.io/github/v/release/behnamazimi/samecmd)](https://github.com/behnamazimi/samecmd/releases/latest)
[![Built with Bun](https://img.shields.io/badge/built_with-Bun-000000?logo=bun&logoColor=white)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Same commands. Any stack. Zero config.** Type `dev`, `test` or `build` in any project and samecmd runs the right tool for it.

Is it `pnpm dev`, `cargo run` or `make dev`? `npm test`, `uv run pytest` or `go test ./...`? If you switch between projects, you look this up every day. samecmd reads the files the project already has (`package.json`, `Cargo.toml`, `Makefile`, `uv.lock`, …) when you `cd` in, and gives you the same short commands everywhere.

```bash
cd ~/projects/web-app   && dev     # → pnpm run dev
cd ~/projects/api       && dev     # → cargo run
cd ~/projects/pipeline  && test    # → make test   (the Makefile wins over uv)
test --dry-run                     # prints `make test` and doesn't run it
```

24 stacks: Node (pnpm, yarn, bun, npm), Deno, Make, just, Task, Rust, Go, Python (uv, PDM, Poetry, Hatch, pip), Ruby, Rails, PHP, Laravel, .NET, Gradle, Maven and Docker Compose. Works in zsh, bash and fish. Installs as a single binary, with no runtime to install.

![samecmd demo](demo.gif)

## Get started

```bash
curl -fsSL https://github.com/behnamazimi/samecmd/releases/latest/download/install.sh | bash
samecmd setup              # adds one line to your zsh, bash or fish config
```

Open a new terminal, `cd` into any project, and run `samecmd list` to see your commands. More install options are under [Installation](#installation).

## Why not aliases, direnv, Makefile or just?

- **Aliases** are global. `alias dev='pnpm dev'` is wrong as soon as you `cd` into a Rust repo. samecmd's commands change with the directory.
- **direnv** loads a different setup for each directory, but you write and maintain an `.envrc` in every repo. samecmd needs nothing new in the repo.
- **just, Task and make** need someone to write a file for each repo, and every repo picks its own names. samecmd gives every repo the same names, including repos you don't own. If a repo has a Makefile, justfile or Taskfile, samecmd runs what's in it.

## Safe by default

- **Shell builtins stay intact.** `test` and `help` are shell builtins. samecmd's `test` runs your test suite only when you type it at the prompt. `test -f file` in scripts, functions and rc files still calls the real builtin. In fish, `test` expands to `samecmd run test` as you type it, except inside shell code such as `if test -f file`, so scripts never see it. samecmd never takes over `cd`, `ls`, `rm` or shell keywords.
- **Project-defined commands need your approval.** Commands from a repo's `samecmd.yml`, or from extra scripts you choose to expose, don't run until you approve them, and samecmd asks again when the file changes. See [Custom commands](#custom-commands).
- **You can always check before running.** `--dry-run` prints the exact command. `samecmd why` shows which files were found and how each command was resolved.

## Who is this for?

- You switch between projects and type the wrong command. `test` should just work, whether the project uses Jest, pytest, `cargo test` or a Makefile.
- Your team keeps asking "how do I run this?" Commit a `samecmd.yml`, and everyone who uses samecmd gets the same commands without reading docs.
- You're moving from yarn to pnpm, or from Poetry to uv. The tool changes, but `dev` and `test` stay the same.

## Installation

### Quick install

```bash
curl -fsSL https://github.com/behnamazimi/samecmd/releases/latest/download/install.sh | bash
```

Installs the prebuilt binary for your platform from the [latest release](https://github.com/behnamazimi/samecmd/releases/latest) to `~/.local/bin/samecmd`, after checking it against the release's `SHA256SUMS`. On Windows, run it from **WSL** or **Git Bash**; native `cmd.exe`/PowerShell can't run `.sh` scripts directly.

> [!TIP]
> Installing somewhere else? Set `SAMECMD_INSTALL_DIR` for the script, e.g. `curl -fsSL .../install.sh | SAMECMD_INSTALL_DIR=/usr/local/bin bash` for a system-wide install. Pin a specific release with `curl -fsSL .../install.sh | SAMECMD_VERSION=<version> bash`.

### Homebrew

```bash
brew tap behnamazimi/samecmd https://github.com/behnamazimi/samecmd
brew install behnamazimi/samecmd/samecmd
```

Use the full name: Homebrew refuses short names from taps you haven't trusted. Upgrade with `brew upgrade samecmd` instead of `samecmd upgrade`.

### From source

Requires [Bun](https://bun.sh).

```bash
git clone https://github.com/behnamazimi/samecmd.git
cd samecmd
bun install
make install
```

This installs the binary to `~/.local/bin/samecmd`. For a system-wide install, use `sudo make install-system` instead.

### Finish setup

Whichever way you installed, wire it into your shell:

```bash
samecmd setup
```

This detects your shell (zsh, bash or fish), adds the hook to your rc file, and tells you to reload it. You only do this once. After that, commands are set up automatically every time you `cd`.

## How it works

`cd` into a directory and samecmd looks for files it recognizes — `package.json`, `Cargo.toml`, `go.mod`, `Makefile`, and more — then maps the tool those files imply onto standard command names.

```bash
samecmd list
```

```text
samecmd common: Node/pnpm (pnpm-lock.yaml), Node/npm (package.json)

  deps       pnpm install     [common]
  dev        pnpm run dev     [common]
  build      pnpm run build   [common]
  test       pnpm test        [common]
  lint       pnpm run lint    [common]
  fmt        pnpm run fmt     [common]
  typecheck  pnpm run tsc     [common]
```

For Node projects, samecmd checks your actual `package.json` scripts, so a command only shows up if the script exists. It also recognizes common variants: a project with a `lint:format` script gets `fmt`. In a pnpm, yarn or bun workspace, each package uses the workspace root's lockfile, so `dev` runs with the package manager the monorepo actually uses.

Other stacks work the same way: a command is listed only when the project has what it needs. A uv project gets `lint` if it declares Ruff or flake8, and a Go or Rust library has no `dev`. `samecmd why` says what was left out and what it needs.

Not sure why a command resolved the way it did? Run `samecmd why` for a full explanation.

Arguments after a command pass straight through to the underlying tool:

```bash
dev --host 0.0.0.0 --port 3000    # → pnpm run dev --host 0.0.0.0 --port 3000
test --watch                       # → pnpm test --watch  (npm gets `npm test -- --watch`)
test -v                            # → task test -- -v  (your Taskfile reads it as {{.CLI_ARGS}})
build --no-cache                   # in a Docker Compose project: docker compose build --no-cache
```

Arguments are passed to the tool unchanged. samecmd never re-parses them as shell code.

Add `--dry-run` as the last argument to print the resolved command instead of running it. To pass `--dry-run` to the tool itself, put `--` before it:

```bash
build --dry-run             # → pnpm run build   (printed, not executed)
release -- --dry-run        # → pnpm run release -- --dry-run   (run)
```

Commands always run from the project root, even when you call them from a subfolder. `$SAMECMD_CWD` holds the folder you ran them from, for scripts that need to resolve paths you typed there.

## Supported stacks

| Stack            | Detected by                                           |
| ---------------- | ----------------------------------------------------- |
| Make             | `Makefile`, `makefile`, or `GNUmakefile`              |
| just             | `justfile`, `Justfile`, or `.justfile`                |
| Task             | `Taskfile.yml` (or any name Task itself accepts)      |
| Rails            | `Gemfile` with `bin/rails`                            |
| Laravel          | `composer.json` with `artisan`                        |
| Node/pnpm        | `pnpm-lock.yaml`                                      |
| Node/yarn        | `yarn.lock`                                           |
| Node/bun         | `bun.lockb` or `bun.lock`                             |
| Node/npm         | `package.json`                                        |
| Deno             | `deno.json` or `deno.jsonc`                           |
| Rust             | `Cargo.toml`                                          |
| Go               | `go.mod`                                              |
| Python/uv        | `uv.lock`                                             |
| Python/PDM       | `pdm.lock`                                            |
| Python/Poetry    | `poetry.lock`                                         |
| Python/Hatch     | `pyproject.toml` with `[tool.hatch]`                  |
| Python/pip       | `setup.py`                                            |
| Python/pyproject | `pyproject.toml` (any other build backend)            |
| Ruby             | `Gemfile`                                             |
| PHP              | `composer.json`                                       |
| .NET             | `*.sln`, `*.slnx`, `*.csproj`, `*.fsproj`, `*.vbproj` |
| Gradle           | `gradlew`, `build.gradle`, or `build.gradle.kts`      |
| Maven            | `pom.xml`                                             |
| Docker           | `docker-compose.yml` / `compose.yaml`                 |

If a directory matches more than one stack, the one higher in this table wins, so a Makefile always comes first. In a Python project with a Makefile, `test` runs `make test`. If the Makefile has no `test` target, samecmd uses the other stack instead (`uv run pytest`) and `samecmd why` tells you it did. justfiles and Taskfiles work the same way. If `make`, `just` or `task` isn't installed, samecmd skips that file and uses the next stack.

Rails and Laravel apps also take commands they lack from a `package.json` next to them, so `build` still builds your assets.

Recipes and tasks pulled in from other files (`import` and `mod` in a justfile, `includes` in a Taskfile) aren't detected.

### Canonical commands

Every stack maps onto the same short names, where they make sense for that ecosystem:

| Command     | What it does                       |
| ----------- | ---------------------------------- |
| `deps`      | Install dependencies               |
| `dev`       | Start the dev server / run the app |
| `build`     | Compile or bundle for production   |
| `gen`       | Run code generation                |
| `test`      | Run the test suite                 |
| `e2e`       | Run end-to-end tests               |
| `bench`     | Run benchmarks                     |
| `lint`      | Check for code issues              |
| `fmt`       | Format code                        |
| `typecheck` | Type-check without building        |
| `check`     | Run the project's checks           |
| `start`     | Start in production mode           |
| `clean`     | Remove build artifacts             |
| `migrate`   | Run database migrations            |
| `seed`      | Seed the database                  |
| `docs`      | Serve or build documentation       |

Node, Make, just and Task projects also get `storybook`, `storybook-build`, `analyze` and `depcheck` when those scripts or targets exist. In projects with named scripts (Node, Composer, Deno, PDM and Hatch), samecmd also recognizes common variants of these names, so `graphql:codegen`, `test:e2e`, `type-check`, `db:migrate` and similar scripts resolve to the right command.

## Custom commands

Auto-detection covers most cases. When it doesn't, add a `samecmd.yml` to the project (or any directory — it doesn't need to be a recognized project):

```yaml
commands:
  dev: "node --inspect server.js" # override a common command

  deploy:
    cmd: "fly deploy"
    description: "Deploy to production"
```

Anything here overrides the common command of the same name; new names are added alongside it.

> [!IMPORTANT]
> A `samecmd.yml` runs arbitrary shell and ships with the repo — so the first time you run a command from an untrusted one, samecmd shows you what it will run and asks first.
>
> ```bash
> samecmd trust        # review and approve everything in the current project
> samecmd trust --yes  # approve without the interactive prompt
> ```
>
> At the prompt, answer **never** to refuse that repo's commands without being asked again; `samecmd trust` undoes it. Editing the file (e.g. after a `git pull`) re-triggers the prompt. Records live in `~/.config/samecmd/trust.json`; common commands like `npm test` or `cargo build` are never gated.

If you'd rather have samecmd expose _every_ script, target, recipe or task your project defines (`package.json`, `composer.json`, `deno.json`, Makefile, justfile, Taskfile) — not just the canonical set — turn on `expose_scripts`:

```bash
samecmd config expose_scripts true
```

These scripts and targets need the same approval as `samecmd.yml` commands before they run. For a Makefile, justfile or Taskfile, any edit to the file asks again.

## Settings

```bash
samecmd config                      # show all settings
samecmd config list_on_enter        # read one
samecmd config list_on_enter true   # change one
samecmd config enabled false        # turn samecmd off without touching your shell config
```

Changes take effect in your current shell right away.

| Setting          | Default | What it does                                                         |
| ---------------- | ------- | -------------------------------------------------------------------- |
| `enabled`        | `true`  | **Kill switch** — `false` turns samecmd off without touching your rc |
| `list_on_enter`  | `false` | Print available commands whenever you enter a project                |
| `expose_scripts` | `false` | Expose scripts/targets outside the canonical set                     |

Some directories — a monorepo root, a scratch folder, home itself — shouldn't activate samecmd even if they look like a project:

```bash
samecmd ignore add            # ignore the current directory
samecmd ignore add ~/scratch  # ignore a specific path
samecmd ignore remove         # unignore the current directory (or the ignored project you're inside)
samecmd ignore list           # show everything ignored
```

Ignoring a project also covers its subfolders (`src/`, `tests/`, …). A monorepo package with its own `package.json` is a project of its own, so ignoring the monorepo root leaves its packages active.

## Troubleshooting

**A command isn't showing up.** Run `samecmd list` to see what's available and `samecmd why` to see how it was resolved. Make sure the underlying tool is actually installed (`which pnpm`, `which cargo`, …).

**Multiple lockfiles warning:**

```text
[samecmd] Warning: multiple lockfiles found (pnpm-lock.yaml, package-lock.json).
          Using pnpm. Remove package-lock.json if you've fully migrated.
```

Delete the stale lockfile and the warning goes away.

## Upgrade

```bash
samecmd upgrade          # install the latest release
samecmd upgrade 0.2.0    # install a specific version
```

samecmd downloads the binary for your platform, checks it against the release's `SHA256SUMS`, makes sure it starts, and only then swaps it in. If any step fails, your current binary stays as it was. If samecmd lives in a folder you can't write to, such as `/usr/local/bin`, run `sudo samecmd upgrade`.

## Uninstall

No need to clone the repo:

```bash
curl -fsSL https://raw.githubusercontent.com/behnamazimi/samecmd/main/uninstall.sh | bash
```

This removes the shell hook, the binary and `~/.config/samecmd`, wherever samecmd was installed. If you have a clone of the repo, `make uninstall` does the same thing.
