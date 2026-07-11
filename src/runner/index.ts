import { loadProjectContext, type ProjectContext, type ResolvedCommand } from "../project/resolve";
import { promptTrustAndPersist } from "../trust/source";
import { log, output, formatRunHeader } from "../cli-ui";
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

export async function runCommand(
  commandName: string,
  args: string[],
  dryRun = false,
  executor: ProcessExecutor = bunProcessExecutor,
): Promise<number> {
  const { context, systemConfig } = await loadProjectContext();

  if (systemConfig.disabled) {
    log.error("samecmd is disabled.", "Run 'samecmd config set disabled false' to re-enable.");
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

  const fullCommand = args.length > 0 ? `${command.cmd} ${args.join(" ")}` : command.cmd;

  if (dryRun) {
    output(fullCommand);
    return 0;
  }

  if (!(await ensureSourceTrustedForRun(context, command))) {
    return 1;
  }

  log.line(formatRunHeader(getVersion(), commandName));

  if (Bun.env.SAMECMD_DEBUG) {
    log.line(`[samecmd] Project root: ${context.projectRoot}`);
    log.line(`[samecmd] Stack: ${context.stackName || "unknown"}`);
    log.line(`[samecmd] Indicator: ${context.indicator || "unknown"}`);
    log.line(`[samecmd] Executing: ${fullCommand}`);
  }

  const proc = executor.spawn(fullCommand, { cwd: context.projectRoot });

  const onSigint = () => proc.kill();
  process.on("SIGINT", onSigint);
  try {
    return await proc.exited;
  } finally {
    process.off("SIGINT", onSigint);
  }
}
