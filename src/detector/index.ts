import { STACK_DEFINITIONS, sortByPriority } from "./stacks";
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

  const sortedIndicators = sortByPriority(indicators);

  const primaryIndicator = sortedIndicators[0];
  if (!primaryIndicator) return emptyResult({ projectRoot, warnings, allIndicators: indicators });

  let stack = primaryIndicator.stack;
  let stackDef = STACK_DEFINITIONS[stack];

  if (stack === "node-npm") {
    const upgraded = await findLockfileAbove(projectRoot);
    if (upgraded) {
      stack = upgraded;
      stackDef = STACK_DEFINITIONS[stack];
    }
  }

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
