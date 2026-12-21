import {
  STACK_DEFINITIONS,
  COMMAND_CATALOG,
  checkPackageJsonScripts,
  checkTaskFileTargets,
  isTaskRunner,
  sortByPriority,
  TASK_RUNNERS,
  type StackType,
  type TaskRunner,
  type CommandName,
  type StackDefinition,
} from "./stacks";
import { adaptCommands, type AdaptedCommands } from "./adapt";
import { formatNote } from "../cli-ui";
import type { CommonCommand } from "./types";

/** Per-resolution cache: a fallback lookup runs once per command, but a stack adapts once. */
type AdaptCache = Map<StackType, Promise<AdaptedCommands>>;

function adaptOnce(cache: AdaptCache, stack: StackType, dir: string): Promise<AdaptedCommands> {
  let adapted = cache.get(stack);
  if (!adapted) cache.set(stack, (adapted = adaptCommands(stack, dir)));
  return adapted;
}

export async function resolveCommands(
  projectRoot: string,
  primaryStack: StackType,
  primaryStackDef: StackDefinition,
  allIndicators: Array<{ indicator: string; stack: StackType }>,
  warnings: string[],
): Promise<CommonCommand[]> {
  const commands: CommonCommand[] = [];
  const commandNames = COMMAND_CATALOG.map((c) => c.name);

  const availableScripts = primaryStack.startsWith("node-")
    ? await checkPackageJsonScripts(projectRoot, commandNames)
    : null;

  const taskRunner = isTaskRunner(primaryStack) ? primaryStack : null;
  const availableTargets = taskRunner
    ? await checkTaskFileTargets(taskRunner, projectRoot, commandNames)
    : null;

  const adaptCache: AdaptCache = new Map();
  const adapted = await adaptOnce(adaptCache, primaryStack, projectRoot);
  // Gaps in an app framework may be filled below, so nothing is reported for those.
  if (adapted.missing.length > 0 && !primaryStackDef.fillsGaps) {
    warnings.push(
      formatNote(
        `Not listed, because this project doesn't have what they need: ${adapted.missing.join(", ")}.`,
      ),
    );
  }

  for (const cmdName of commandNames) {
    const baseCmd = adapted.commands[cmdName];
    if (!baseCmd) {
      if (primaryStackDef.fillsGaps) {
        const fallback = await findFallbackCommand(
          cmdName,
          allIndicators,
          projectRoot,
          warnings,
          adaptCache,
        );
        if (fallback) commands.push(fallback);
      }
      continue;
    }

    if (availableScripts) {
      const resolved = resolveNodeCommand(cmdName, baseCmd, availableScripts);
      if (resolved) commands.push(resolved);
      continue;
    }

    if (taskRunner && availableTargets) {
      const resolved = await resolveTaskRunnerCommand(
        taskRunner,
        cmdName,
        baseCmd,
        availableTargets,
        allIndicators,
        projectRoot,
        warnings,
        adaptCache,
      );
      if (resolved) commands.push(resolved);
      continue;
    }

    commands.push(resolveStackOverride(primaryStack, cmdName, baseCmd, warnings));
  }

  return commands;
}

export function resolveNodeCommand(
  cmdName: CommandName,
  baseCmd: string,
  availableScripts: Map<CommandName, string>,
): CommonCommand | null {
  const actualScript = availableScripts.get(cmdName);
  if (!actualScript) {
    return cmdName === "deps" ? { name: cmdName, cmd: `${baseCmd.split(" ")[0]} install` } : null;
  }
  // An alias always goes through `<pm> run`: `npm test` → `npm test:unit` isn't a valid npm command.
  const cmd = actualScript === cmdName ? baseCmd : `${baseCmd.split(" ")[0]} run ${actualScript}`;
  return { name: cmdName, cmd };
}

export async function resolveTaskRunnerCommand(
  runner: TaskRunner,
  cmdName: CommandName,
  baseCmd: string,
  availableTargets: Set<CommandName>,
  allIndicators: Array<{ indicator: string; stack: StackType }>,
  projectRoot: string,
  warnings: string[],
  adaptCache: AdaptCache = new Map(),
): Promise<CommonCommand | null> {
  if (availableTargets.has(cmdName)) {
    return { name: cmdName, cmd: baseCmd };
  }
  const fallback = await findFallbackCommand(
    cmdName,
    allIndicators,
    projectRoot,
    warnings,
    adaptCache,
  );
  if (fallback) {
    warnings.push(
      formatNote(
        `${STACK_DEFINITIONS[runner].indicator} found but has no '${cmdName}' ${TASK_RUNNERS[runner].noun}. Falling back to ${fallback.cmd}.`,
      ),
    );
    return fallback;
  }
  return null;
}

export function resolveStackOverride(
  stack: StackType,
  cmdName: CommandName,
  baseCmd: string,
  warnings: string[],
): CommonCommand {
  if (stack === "go" && cmdName === "lint" && !Bun.which("golangci-lint")) {
    warnings.push(formatNote("golangci-lint not found. Using 'go vet ./...' instead."));
    return { name: cmdName, cmd: "go vet ./..." };
  }
  return { name: cmdName, cmd: baseCmd };
}

/**
 * The command another stack detected in the same directory would provide, applying
 * the same checks as a primary stack: its tool must be installed, and stack
 * overrides (e.g. Go's golangci-lint fallback) apply.
 */
export async function findFallbackCommand(
  cmdName: CommandName,
  allIndicators: Array<{ indicator: string; stack: StackType }>,
  projectRoot: string,
  warnings: string[] = [],
  adaptCache: AdaptCache = new Map(),
): Promise<CommonCommand | null> {
  const sorted = sortByPriority(allIndicators);

  for (const { stack } of sorted.slice(1)) {
    const stackDef = STACK_DEFINITIONS[stack];
    if (stackDef.verifyBinary && !Bun.which(stackDef.verifyBinary)) continue;
    const cmd = (await adaptOnce(adaptCache, stack, projectRoot)).commands[cmdName];
    if (!cmd) continue;

    if (stack.startsWith("node-")) {
      const availableScripts = await checkPackageJsonScripts(projectRoot, [cmdName]);
      const resolved = resolveNodeCommand(cmdName, cmd, availableScripts);
      if (!resolved) continue;
      return resolved;
    }

    if (isTaskRunner(stack)) {
      const targets = await checkTaskFileTargets(stack, projectRoot, [cmdName]);
      if (!targets.has(cmdName)) continue;
    }

    return resolveStackOverride(stack, cmdName, cmd, warnings);
  }

  return null;
}
