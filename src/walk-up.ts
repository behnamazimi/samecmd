import { resolve, dirname } from "node:path";
import { realpathSync } from "node:fs";
import { MAX_WALK_UP_LEVELS } from "./constants";

/**
 * True once `dir` is a git repository root. `.git` is normally a directory
 * (Bun.file().exists() returns false for those — hence `.git/HEAD`); it's a
 * plain file for worktrees/submodules (a `gitdir:` pointer), hence the
 * second check.
 */
export async function isGitBoundary(dir: string): Promise<boolean> {
  return (await Bun.file(`${dir}/.git/HEAD`).exists()) || (await Bun.file(`${dir}/.git`).exists());
}

export interface WalkUpOptions {
  maxLevels?: number;
  resolveSymlinks?: boolean;
  stopAt?: (dir: string) => Promise<boolean>;
}

/**
 * Walk up from startDir. `check` returns a match (walk stops, value is
 * returned) or null/undefined to keep climbing. If `stopAt` fires at a
 * directory with no match, the walk stops there and returns null.
 */
export async function walkUpUntil<T>(
  startDir: string,
  check: (dir: string) => Promise<T | null | undefined>,
  opts: WalkUpOptions = {},
): Promise<T | null> {
  const resolveSymlinks = opts.resolveSymlinks ?? true;
  const maxLevels = opts.maxLevels ?? MAX_WALK_UP_LEVELS;
  let current = resolveSymlinks ? resolve(realpathSync(startDir)) : resolve(startDir);
  let levels = 0;

  while (levels < maxLevels) {
    const result = await check(current);
    if (result != null) return result;
    if (opts.stopAt && (await opts.stopAt(current))) return null;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
    levels++;
  }
  return null;
}
