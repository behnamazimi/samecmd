# samecmd — LLM Context

samecmd is a shell tool that gives every project the same short command names (`dev`, `build`, `test`, `fmt`, …) regardless of the tooling underneath. It runs as a shell hook on `cd` and injects shell functions for the current project.

## Architecture

```
cli.ts (citty subcommands; runInternalCommand handles init/activate/run/teardown)
  → shell/{init,activate,setup}.ts   generate the eval'd shell hook
  → runner/index.ts                  runs a resolved command via runner/executor.ts
                                      (Bun.spawn in prod, swappable ProcessExecutor in tests)
  → project/resolve.ts               merges catalog + samecmd.yml + exposed scripts, trust-gated
      → detector/index.ts             walks up, picks a stack, resolves catalog commands
      → detector/adapt.ts             drops or changes stack commands the project can't run
      → config/loader.ts              reads samecmd.yml
      → trust/source.ts, config/trust.ts   hash-based trust for samecmd.yml + exposed scripts
  → cli-ui.ts                        all output (stdout via `output`, stderr via `log.*`)
```

`loadProjectContext()` in `project/resolve.ts` is the one call every CLI/runner/activate
entry point uses to get `{ context, systemConfig }` — add new call sites through it rather
than re-deriving `resolveProject`'s options inline.

## Detection flow

1. `detectProject` (`detector/index.ts`) walks up from cwd via `walkUpToFindProject` until a git boundary or a known indicator file.
2. `findAllIndicators` collects every stack indicator present in that directory; `sortByPriority` breaks ties — first wins.
3. One override, applied before the primary stack is picked: for `node-npm`, `findLockfileAbove` walks further up for a pnpm/yarn/bun lockfile (monorepo workspace root) and upgrades the detected stack if found.
4. `resolveCommands` (`detector/commands.ts`) builds one command per catalog entry: node stacks check `package.json` scripts and splice in an alias (`resolveNodeCommand`), task runners (`make`, `just`, `task`) check the entries in their own file (`resolveTaskRunnerCommand`), everything else uses the stack's adapted commands (step 6) through `resolveStackOverride` (e.g. Go's `golangci-lint`-missing fallback). A missing target falls through to `findFallbackCommand`, which checks the _other_ stacks detected in the same directory for a definition, with the same binary check and `resolveStackOverride` a primary stack gets. `TASK_RUNNERS` in `stacks.ts` holds each runner's file names (in the tool's own lookup order) and parser; `readTaskFile` reads the one the tool would. Parsing is static, so just's `import`/`mod` and Task's `includes` aren't followed.
5. A task runner whose binary is missing is skipped with a warning when another stack is present, so a justfile never hides a project's `package.json` commands.
6. `adaptCommands` (`detector/adapt.ts`) turns a stack's table into what this project can run: Python tools only when declared (never read from lockfiles, which list transitive packages), Go/Rust `dev` only with a main package or binary, Composer/Deno/PDM/Hatch scripts through the catalog aliases. What it leaves out goes in `missing`, shown by `samecmd why`. New stack commands that need a tool or file belong here, not in the static table.
7. Stacks with `fillsGaps` (Rails, Laravel) take commands they lack from the next stacks through `findFallbackCommand`, since their `package.json` only builds assets. Plain Ruby and PHP rank below Node (React Native apps have a Gemfile too).
8. `deps` is the one Node command listed without a script: it falls back to `<pm> install`.

## Trust model (`samecmd.yml`)

- `config/trust.ts` stores a `path → { status, hash }` map (SHA-256 of file content) in `trust.json`. States: `distrusted` (no record), `trusted` (hash matches), `changed` (hash differs since trusted), `blocked` (answered "never" at the trust prompt; `samecmd trust` undoes it).
- `trust/source.ts::evaluateTrustSource` is the shared gate for both samecmd.yml and exposed scripts: computes trust state, then partitions candidate commands into `accepted`/`skipped` (dangerous builtin, invalid name).
- `promptTrustAndPersist` blocks `samecmd run` behind a yes / no / never `prompt()` when untrusted or changed (never records `blocked`); a `blocked` source is refused without prompting, and `activate` doesn't nudge about it. `resolveProject`'s `includeDistrusted` option lets `list`/`why`/`activate` still see distrusted commands (flagged, not hidden) since they don't execute anything.

## Custom project scripts (`expose_scripts`)

- Gated by the `expose_scripts` user config key. When on, `resolveProject` reads _every_ `package.json` script / task file entry via `getAllPackageJsonScripts`/`taskFileTargetMap` (unfiltered — unlike the catalog-filtered `checkPackageJsonScripts`/`checkTaskFileTargets` detection uses).
- Trust is pinned to the script bodies for `package.json` and to the whole file text for Makefiles, justfiles and Taskfiles, so a recipe edit re-prompts.
- Catalog/samecmd.yml commands win on name collision — filtered out before the trust check, so a shadowed script never shows as accepted or skipped.
- Goes through the same `evaluateTrustSource`/`promptTrustAndPersist` gate as samecmd.yml, under its own trust-store entry (keyed by the `package.json`/task file path, not samecmd.yml's).

## `COMMAND_CATALOG` — single source of truth

Defined in `stacks.ts` as `as const satisfies readonly CommandSpec[]`. Every canonical command name, display sort order, and Node script alias list lives here. `COMMAND_SCRIPT_ALIASES` and `CommandName` are both derived from it — never duplicated.

```ts
export const COMMAND_CATALOG = [
  { name: "deps", sortOrder: 0 },
  { name: "dev", sortOrder: 1, aliases: ["serve", "develop"] },
  { name: "build", sortOrder: 2, aliases: ["compile", "bundle"] },
  { name: "gen", sortOrder: 3, aliases: ["generate", "codegen", "graphql:codegen", "proto"] },
  // … more entries; see stacks.ts
] as const satisfies readonly CommandSpec[];

export type CommandName = (typeof COMMAND_CATALOG)[number]["name"];
```

Integrity is enforced by tests: no alias can appear under two canonicals, no duplicates within one canonical, no alias can shadow a canonical key.

## `StackDefinition` interface

```ts
interface StackDefinition {
  name: string; // display name, e.g. "Node/pnpm"
  indicator: string; // primary file that signals this stack
  priority: number; // lower wins ties — see priority table below
  commands: Partial<Record<CommandName, string>>;
  verifyBinary?: string; // warn instead of registering if this binary is missing
  indicatorVariants?: string[]; // alternate indicator filenames (e.g. bun.lock)
  checkIndicator?: (dir: string) => Promise<boolean>; // extra disambiguation (Hatch vs. plain pyproject.toml)
  indicatorPattern?: RegExp; // indicator without a fixed name (*.csproj)
  fillsGaps?: boolean; // take missing commands from the next stacks (Rails, Laravel)
}
```

`makeNodeStack(pm, indicator, priority, extras)` builds the four Node package-manager variants from one template, and `makeTaskRunnerStack` does the same for Make, just and Task.

## Stack priorities (lower = higher priority)

Make(1) → just(2) → Task(3) → Rails(4) → Laravel(5) → pnpm(6) → yarn(7) → bun(8) → npm(9) → Deno(10) → Rust(11) → Go(12) → uv(13) → PDM(14) → Poetry(15) → Hatch/pyproject(16) → pip/setup.py(17) → plain pyproject(18) → Ruby(19) → PHP(20) → .NET(21) → Gradle(22) → Maven(23) → Docker(24)

## Shell integration notes

- **fish**: hooks `--on-variable PWD`; `activate fish` prints fish syntax (`fishActivateScript`) and is piped to `source`. Fish can't define some builtins as functions (`test`), and function names can't contain `/`, so those become abbreviations (`FISH_BUILTINS`), which expand only when typed, and not in a line holding shell code (`_samecmd_expand`). The rc line is guarded by `status is-interactive`, because fish reads `config.fish` for scripts too.
- **zsh**: uses `chpwd` hook — fires only on directory change. Correct by design.
- **bash**: uses `PROMPT_COMMAND` — fires on every prompt. Guarded with `$_SAMECMD_LAST_DIR` to skip if `$PWD` unchanged.
- `activate` outputs shell code that is `eval`'d. It unregisters previous functions before registering new ones via `$_SAMECMD_ACTIVE`.
- Unregistration uses `unfunction $cmd 2>/dev/null || unset -f $cmd 2>/dev/null` so it works in both zsh (has `unfunction`) and bash (only has `unset -f`).
- Generated functions call `command samecmd run <name> -- "$@"` so a function can never resolve back to itself.
- `init` also defines a `samecmd` shell function that re-runs `activate` after `config <key> <value>`, `ignore add/remove` and `trust`, so changes apply without a `cd` (`RELOAD_WRAPPER` in `init.ts`).
- A command whose name is also a shell builtin (`SHELL_BUILTINS` in `constants.ts`, e.g. `test`, `help`) is wrapped in a guard (`functionDefinition` in `activate.ts`): it runs samecmd only when typed at the prompt (zsh `ZSH_EVAL_CONTEXT == toplevel:shfunc`, bash `${#FUNCNAME[@]} -eq 1`); calls from functions, rc files and sourced scripts fall through to the real builtin.

## User-facing CLI

Seven subcommands appear in `samecmd --help`:

| Command   | What it does                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| `setup`   | Writes the `samecmd init <shell>` line to the user's zsh, bash or fish config (idempotent)                       |
| `list`    | Print available commands in the current directory                                                                |
| `why`     | Explain which indicators were found and how commands were resolved                                               |
| `trust`   | Trust the current project's `samecmd.yml` and custom scripts in one pass (interactive; `--yes` skips the prompt) |
| `config`  | Show all settings (bare), read one (`config <key>`) or change one (`config <key> <value>`)                       |
| `ignore`  | Manage the directory ignore list (add / remove / list)                                                           |
| `upgrade` | Replace the installed binary with a GitHub release (latest or pinned), verified against its `SHA256SUMS`         |

Internal commands (`init`, `activate`, `run`, `teardown`) are handled by `runInternalCommand(process.argv)` before citty runs — they never appear in help output.

## Releases and `upgrade` (`upgrade/index.ts`)

- `release.yml` publishes the six binaries, a `SHA256SUMS` file and `install.sh` on each version bump. `install.sh` and `samecmd upgrade` both refuse a binary that isn't listed in `SHA256SUMS` or doesn't match it.
- `upgrade` finds the latest version from the `releases/latest` redirect (no REST API rate limit), writes the new binary next to the current one, runs its `--version`, then renames it into place. Windows renames the running `.exe` to `.old` first.
- A binary under Homebrew's `Cellar/` is refused with a pointer to `brew upgrade samecmd`. The formula lives in `behnamazimi/homebrew-tap`; after a release, `release.yml` runs that repo's `update-samecmd.yml`, which regenerates it. That needs the `HOMEBREW_TAP_TOKEN` secret (without it, the job only warns).
- It refuses to run unless `process.execPath` is named `samecmd*`: from source, execPath is Bun itself.
- Everything external (fetch, execPath, platform, the `--version` probe) comes through `UpgradeDeps`, swapped for fakes in tests.

## User config (`~/.config/samecmd/config.yml`)

```yaml
enabled: true # kill switch — false deactivates without touching shell config
list_on_enter: false # print samecmd list on every cd into a project
expose_scripts: false # also expose package.json/task file entries outside COMMAND_CATALOG
ignored_dirs:
  - /Users/me/scratch # matches this dir, or any dir whose project root is this dir
```

Boolean keys managed via `samecmd config [<key> [<value>]]`. Directory ignore list managed via `samecmd ignore add/remove/list`.

## samecmd.yml (project-level)

```yaml
commands:
  dev: "node --inspect server.js" # override common command
  migrate:
    cmd: "node scripts/migrate.js"
    description: "Run database migrations" # custom command
```

Commands in `samecmd.yml` override common commands of the same name. Invalid names (shell builtins, non-alphanumeric) are rejected with a warning.

## Commands, sources, and origins

`ResolvedCommand` (`project/resolve.ts`) has two independent-sounding fields:

- `source: "common" | "custom"` — display grouping only (does it render under `list`'s "Custom commands:" header?).
- `origin: "catalog" | "config" | "script"` — where the definition actually came from; drives which trust gate (`configSource`/`scriptsSource`) applies on `run`.

A samecmd.yml command that redefines a catalog name gets `source: "common"` (still groups with the built-ins) plus `overridden: true`, but `origin: "config"` (still trust-gated) — display grouping and trust origin are allowed to disagree on purpose.

## Output channels (`cli-ui.ts`)

- `output()` → stdout only. The result the caller asked for (shell code to `eval`, dry-run command, table/config output) — must stay pristine, so it's the only function that writes there.
- `log.*()` → stderr only. Everything samecmd says _about_ the process (errors, warnings, prompts) — physically can't corrupt the `eval`'d stdout.
- Both route through a swappable `Writer` (`processWriter` by default, `setWriter()` in tests) rather than calling `process.std*.write` directly — see `cli-ui.test.ts`.
- Color is decided per-stream (`out` for stdout content, `err` for stderr content) off that stream's own `isTTY`/`NO_COLOR`/`FORCE_COLOR` — a single global would mis-color one stream whenever they diverge (e.g. `samecmd why > file`).

## Dev commands

```bash
bun test                        # run all tests
bun run typecheck               # tsc --noEmit
bun run lint                    # oxlint .
bun run format                  # oxfmt .
bun run check                   # typecheck + lint + format
bun run check:ci                # typecheck + lint + oxfmt --check + tests
bun run smoke                   # run commands with the real tools (needs `bun run build`)
make dev-shell                  # spawn zsh with samecmd loaded from source
bun run src/cli.ts list         # run CLI from source
```

## Examples

`examples/` has one directory per stack. All are self-contained with minimal indicator files. Python examples use a `Makefile` wrapper (always available) so commands show without the Python tool installed. `with-config` and `python-hatch-with-config` demonstrate `samecmd.yml` overrides. `node-bun-text-lock` demonstrates detection of Bun's text-format lockfile (`bun.lock`). `make-with-blocked-builtins` shows names that are never registered (and `help`, a guarded builtin). `node-python-polyglot` is a pnpm + uv repo that must not trigger the multiple-lockfiles warning. `path with #hash` is a directory whose path needs quoting in `config.yml`. `python-pyproject` is a plain `pyproject.toml` project. `make-gnumakefile` covers `GNUmakefile`, multi-target lines and double-colon rules. `make-go-fallback` shows Make falling back to Go with Go's own checks. `just-project` and `task-project` cover aliases and private/internal entries; `just-project` also falls back to npm for `dev`. `rails-project` and `laravel-project` cover framework apps with a `package.json` for assets; `deno-project` and `dotnet-project` cover tasks and pattern-based detection.

## Constraints

- Compile only with `--no-compile-autoload-dotenv --no-compile-autoload-bunfig` (`package.json`, `scripts/build-all.sh`). Otherwise the binary runs `preload` scripts from the `bunfig.toml` of any folder you `cd` into, bypassing trust, and leaks that folder's `.env` into commands. `scripts/smoke.sh isolation` checks it.
- Runtime: **Bun only** (`Bun.file`, `Bun.YAML`, `Bun.spawn`, `Bun.which`). Not Node-compatible.
- `tsconfig.json` has `noUncheckedIndexedAccess: true` — array index access returns `T | undefined`. Use `arr[i]!` when the index is guaranteed.
- `DANGEROUS_BUILTINS` (`cd`, `rm`, `ls`, shell reserved words, the builtins samecmd's generated code relies on like `command`/`printf`/`unfunction`, and `samecmd`/`same` themselves) and names starting with `_samecmd` are never registered as command names. Other builtins are allowed behind the guard above.
- `samecmd run` runs from the project root with `SAMECMD_CWD` set to the caller's directory. A trailing `--dry-run` is samecmd's flag unless an earlier `--` hands it to the tool (`parseRunArgs`).
- `samecmd run` passes user args to `sh -c` as positional parameters (`buildInvocation` in `runner/index.ts`), never spliced into the script text. `npm run`/`test`/`start`, `composer run` and Task commands get `--` before user args; `npm install` doesn't. A body that references `$@`/`$1…` places the args itself.
- `config.yml` and `trust.json` are written atomically (`writeFileAtomic`) and never rewritten after a failed parse — reads treat a broken file as defaults/untrusted and warn; writes throw `ConfigFileError`.
- Project root is rejected if it resolves to `$HOME` or `/` to prevent overly broad activation.
- `Bun.file().exists()` returns `false` for directories — use `.git/HEAD` (a real file) as the git boundary marker, not `.git/`.
- Tests use `Bun.write()` for file creation (not `node:fs` `writeFile`). `mkdtemp`, `mkdir`, `rm` from `node:fs/promises` are fine — Bun has no equivalents.
