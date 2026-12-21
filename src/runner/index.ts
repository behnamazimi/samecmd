import { loadProjectContext, type ProjectContext, type ResolvedCommand } from "../project/resolve";
import { promptTrustAndPersist } from "../trust/source";
import { log, output, formatRunHeader } from "../cli-ui";
import { shellQuote } from "../shell-quote";
import { getVersion } from "../constants";
import { bunProcessExecutor, type ProcessExecutor } from "./executor";

/**
 * Blocks execution behind a trust prompt for commands sourced from samecmd.yml
 * or project scripts, picking whichever trust source matches the command's
 * origin. Catalog commands have no trust source and always proceed.
 */
async function ensureSourceTrustedForRun(
  context: ProjectContext,
  command: ResolvedCommand,
): Promise<boolean> {
  const source =
    command.origin === "config"
      ? context.configSource
      : command.origin === "script"
        ? context.scriptsSource
        : null;
  if (!source) return true;

  return promptTrustAndPersist(source, {
    commandName: command.name,
    commandLine: command.body ?? command.cmd,
  });
}

/** A body that references its own args ($@, $*, $1…$9) places them itself instead of having them appended. */
const PLACES_OWN_ARGS = /\$\{?[@*1-9]/;

/**
 * Builds the `sh -c` script plus its positional args. User args are never spliced
 * into the script text, so quoting, `$(…)` and `;` reach the tool as literal strings.
 */
export function buildInvocation(
  command: Pick<ResolvedCommand, "cmd" | "origin">,
  userArgs: string[],
): { script: string; args: string[]; display: string } {
  const cmd = command.cmd.trimEnd();
  // npm, Composer and Task treat `--flags` after a script name as their own unless they follow
  // `--`. `npm install` is npm's own command, so its flags go straight through.
  const needsSeparator =
    command.origin !== "config" &&
    /^(npm (run|test|start)|composer run|task)\b/.test(cmd) &&
    userArgs.length > 0 &&
    userArgs[0] !== "--";
  const args = needsSeparator ? ["--", ...userArgs] : userArgs;
  const quoted = args.map(shellQuote).join(" ");

  if (args.length === 0) return { script: cmd, args, display: cmd };
  if (PLACES_OWN_ARGS.test(cmd)) return { script: cmd, args, display: `${cmd}  # args: ${quoted}` };
  return { script: `${cmd} "$@"`, args, display: `${cmd} ${quoted}` };
}

/**
 * Splits `samecmd run <name> …` args into samecmd's own `--dry-run` and the tool's args.
 * Generated functions call `samecmd run <name> -- "$@"`, so `build --dry-run` arrives as
 * `-- --dry-run`: a trailing `--dry-run` is samecmd's, unless an earlier `--` marks the
 * rest as the tool's (`release -- --dry-run` → the tool gets `-- --dry-run`).
 */
export function parseRunArgs(argv: string[]): { args: string[]; dryRun: boolean } {
  const dashDash = argv.indexOf("--");
  const ownFlags = dashDash === -1 ? [] : argv.slice(0, dashDash);
  const args = dashDash === -1 ? argv : argv.slice(dashDash + 1);
  const trailing = args.at(-1) === "--dry-run" && !args.slice(0, -1).includes("--");
  return {
    args: trailing ? args.slice(0, -1) : args,
    dryRun: trailing || ownFlags.includes("--dry-run"),
  };
}

export async function runCommand(
  commandName: string,
  args: string[],
  dryRun = false,
  executor: ProcessExecutor = bunProcessExecutor,
): Promise<number> {
  const { context, systemConfig } = await loadProjectContext();

  if (systemConfig.enabled === false) {
    log.error("samecmd is turned off.", "Run 'samecmd config enabled true' to turn it back on.");
    return 1;
  }

  if (!context.projectRoot) {
    log.error("No project found in current directory.");
    return 1;
  }

  const command = context.commands.find((c) => c.name === commandName);
  if (!command) {
    log.error(
      `No command '${commandName}' found in this project.`,
      "Run 'samecmd list' to see available commands.",
    );
    return 1;
  }

  const invocation = buildInvocation(command, args);

  if (dryRun) {
    output(invocation.display);
    return 0;
  }

  if (!(await ensureSourceTrustedForRun(context, command))) {
    return 1;
  }

  log.line(formatRunHeader(getVersion(), invocation.display));

  if (Bun.env.SAMECMD_DEBUG) {
    log.line(`[samecmd] Project root: ${context.projectRoot}`);
    log.line(`[samecmd] Stack: ${context.stackName || "unknown"}`);
    log.line(`[samecmd] Indicator: ${context.indicator || "unknown"}`);
    log.line(`[samecmd] Executing: ${invocation.display}`);
  }

  // Commands run from the project root; SAMECMD_CWD tells them where the user actually was.
  const proc = executor.spawn(invocation.script, invocation.args, {
    cwd: context.projectRoot,
    env: { ...process.env, SAMECMD_CWD: process.cwd() },
  });

  const onSigint = () => proc.kill();
  process.on("SIGINT", onSigint);
  try {
    return await proc.exited;
  } finally {
    process.off("SIGINT", onSigint);
  }
}
