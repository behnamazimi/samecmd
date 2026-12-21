import { STACK_DEFINITIONS, isTaskRunner, sortByPriority } from "./stacks";
import { out, formatWarning } from "../cli-ui";
import { walkUpToFindProject, findAllIndicators, findLockfileAbove } from "./walk";
import { resolveCommands } from "./commands";
import type { CommonCommand, DetectionResult } from "./types";

export type { CommonCommand, DetectionResult };

const emptyResult = (
  overrides: Partial<DetectionResult> & { warnings: string[] },
): DetectionResult => ({
  projectRoot: null,
  detectedStack: null,
  stackName: null,
  indicator: null,
  commands: [],
  allIndicators: [],
  ...overrides,
});

export async function detectProject(startDir?: string): Promise<DetectionResult> {
  const cwd = startDir ?? process.cwd();
  const warnings: string[] = [];

  const { projectRoot } = await walkUpToFindProject(cwd);
  if (!projectRoot) return emptyResult({ warnings });

  if (projectRoot === Bun.env.HOME || projectRoot === "/") {
    warnings.push(
      `${out.red("[samecmd]")} ${out.red("Skipped:")} project root resolves to $HOME — too broad to activate safely.`,
    );
    return emptyResult({ warnings });
  }

  const indicators = await findAllIndicators(projectRoot);
  if (indicators.length === 0) return emptyResult({ projectRoot, warnings, allIndicators: [] });

  if (indicators.length > 1) {
    // Only Node package managers compete for one project; uv.lock next to
    // pnpm-lock.yaml is a polyglot repo, not a half-finished migration.
    const lockfiles = indicators.filter(
      (i) => i.stack.startsWith("node-") && i.stack !== "node-npm",
    );
    if (lockfiles.length > 1) {
      const names = lockfiles.map((i) => i.indicator).join(", ");
      warnings.push(
        formatWarning(
          `multiple lockfiles found (${names}).`,
          `Using ${lockfiles[0]?.indicator}. Remove others if you've fully migrated.`,
        ),
      );
    }
  }

  // A workspace package has only package.json; the lockfile above names its real package
  // manager. Applied before picking a primary so task-runner fallbacks use it too.
  const nodeIndicators = indicators.filter((i) => i.stack.startsWith("node-"));
  const workspaceStack =
    nodeIndicators.length === 1 && nodeIndicators[0]!.stack === "node-npm"
      ? await findLockfileAbove(projectRoot)
      : null;
  const sortedIndicators = sortByPriority(
    indicators.map((i) =>
      workspaceStack && i.stack === "node-npm" ? { ...i, stack: workspaceStack } : i,
    ),
  );

  // A task file is a layer over the project's own tooling, so a missing `just` or `task`
  // shouldn't hide the commands the stack underneath still provides.
  while (sortedIndicators.length > 1) {
    const { indicator, stack } = sortedIndicators[0]!;
    const { verifyBinary } = STACK_DEFINITIONS[stack];
    if (!isTaskRunner(stack) || !verifyBinary || Bun.which(verifyBinary)) break;
    sortedIndicators.shift();
    warnings.push(
      formatWarning(
        `${indicator} found but '${verifyBinary}' is not installed.`,
        `Using ${STACK_DEFINITIONS[sortedIndicators[0]!.stack].name} instead.`,
      ),
    );
  }

  const primaryIndicator = sortedIndicators[0];
  if (!primaryIndicator) return emptyResult({ projectRoot, warnings, allIndicators: indicators });

  const stack = primaryIndicator.stack;
  const stackDef = STACK_DEFINITIONS[stack];

  if (stackDef.verifyBinary && !Bun.which(stackDef.verifyBinary)) {
    warnings.push(
      formatWarning(
        `${stackDef.indicator} found but '${stackDef.verifyBinary}' is not installed.`,
        "Commands were not registered.",
      ),
    );
    return {
      projectRoot,
      detectedStack: stack,
      stackName: stackDef.name,
      indicator: stackDef.indicator,
      commands: [],
      warnings,
      allIndicators: indicators,
    };
  }

  const commands = await resolveCommands(projectRoot, stack, stackDef, sortedIndicators, warnings);

  return {
    projectRoot,
    detectedStack: stack,
    stackName: stackDef.name,
    indicator: stackDef.indicator,
    commands,
    warnings,
    allIndicators: indicators,
  };
}
