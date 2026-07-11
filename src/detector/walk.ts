import { dirname } from "node:path";
import { nodeLockfileCandidates, STACK_DEFINITIONS, type StackType } from "./stacks";
import { isGitBoundary, walkUpUntil } from "../walk-up";

export async function walkUpToFindProject(
  startDir: string,
): Promise<{ projectRoot: string | null }> {
  const allIndicatorFiles: string[] = [];
  for (const def of Object.values(STACK_DEFINITIONS)) {
    allIndicatorFiles.push(def.indicator);
    if (def.indicatorVariants) for (const v of def.indicatorVariants) allIndicatorFiles.push(v);
  }

  const projectRoot = await walkUpUntil(startDir, async (dir) => {
    if (await isGitBoundary(dir)) return dir;
    for (const indicator of allIndicatorFiles) {
      if (await Bun.file(`${dir}/${indicator}`).exists()) return dir;
    }
    return null;
  });

  return { projectRoot };
}

export async function findAllIndicators(
  dir: string,
): Promise<Array<{ indicator: string; stack: StackType }>> {
  const found: Array<{ indicator: string; stack: StackType }> = [];

  for (const [stackType, stackDef] of Object.entries(STACK_DEFINITIONS)) {
    const candidates = [stackDef.indicator, ...(stackDef.indicatorVariants ?? [])];
    let foundIndicator: string | null = null;
    for (const candidate of candidates) {
      if (await Bun.file(`${dir}/${candidate}`).exists()) {
        foundIndicator = candidate;
        break;
      }
    }
    if (!foundIndicator) continue;
    if (stackDef.checkIndicator && !(await stackDef.checkIndicator(dir))) continue;
    found.push({ indicator: foundIndicator, stack: stackType as StackType });
  }

  return found;
}

export async function findLockfileAbove(dir: string): Promise<StackType | null> {
  const candidates = nodeLockfileCandidates();
  return walkUpUntil(
    dirname(dir),
    async (current) => {
      // Unlike findConfigFile, a lockfile *at* the boundary itself doesn't count —
      // it belongs to the enclosing repo, not the workspace being upgraded.
      if (await isGitBoundary(current)) return null;
      for (const { file, stack } of candidates) {
        if (await Bun.file(`${current}/${file}`).exists()) return stack;
      }
      return null;
    },
    { stopAt: isGitBoundary },
  );
}
