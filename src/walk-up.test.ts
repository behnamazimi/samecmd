import { describe, test, expect, afterEach } from "bun:test";
import { isGitBoundary, walkUpUntil } from "./walk-up";
import { join } from "node:path";
import { symlink, mkdtemp, mkdir, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

describe("walkUpUntil", () => {
  let tmpRoot: string;

  afterEach(async () => {
    if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
  });

  test("resolves symlinks by default", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-walkup-"));
    const real = join(tmpRoot, "real");
    const link = join(tmpRoot, "link");
    await mkdir(real, { recursive: true });
    await symlink(real, link);
    await Bun.write(join(real, "marker.txt"), "");

    const result = await walkUpUntil(link, async (dir) => {
      return (await Bun.file(`${dir}/marker.txt`).exists()) ? dir : null;
    });

    expect(result).toBe(realpathSync(real));
  });

  test("does not resolve symlinks when disabled", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-walkup-"));
    const real = join(tmpRoot, "real");
    const link = join(tmpRoot, "link");
    await mkdir(real, { recursive: true });
    await symlink(real, link);
    await Bun.write(join(real, "marker.txt"), "");

    const result = await walkUpUntil(
      link,
      async (dir) => ((await Bun.file(`${dir}/marker.txt`).exists()) ? dir : null),
      { resolveSymlinks: false },
    );

    expect(result).toBe(link);
  });

  test("stops climbing at maxLevels without finding a match above it", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-walkup-"));
    const deep = join(tmpRoot, "a", "b", "c");
    await mkdir(deep, { recursive: true });
    await Bun.write(join(tmpRoot, "marker.txt"), "");

    const result = await walkUpUntil(
      deep,
      async (dir) => ((await Bun.file(`${dir}/marker.txt`).exists()) ? dir : null),
      { maxLevels: 1 },
    );

    expect(result).toBeNull();
  });

  test("stopAt short-circuits with null when it fires before a match", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-walkup-"));
    const boundary = join(tmpRoot, "repo");
    const nested = join(boundary, "nested");
    await mkdir(nested, { recursive: true });
    await mkdir(join(boundary, ".git"), { recursive: true });
    await Bun.write(join(boundary, ".git", "HEAD"), "ref: refs/heads/main\n");
    await Bun.write(join(tmpRoot, "marker.txt"), "");

    const result = await walkUpUntil(
      nested,
      async (dir) => ((await Bun.file(`${dir}/marker.txt`).exists()) ? dir : null),
      { stopAt: isGitBoundary },
    );

    expect(result).toBeNull();
  });
});

describe("isGitBoundary", () => {
  let tmpRoot: string;

  afterEach(async () => {
    if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
  });

  test("true for a directory-style repo (.git/HEAD present)", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-gitboundary-"));
    await mkdir(join(tmpRoot, ".git"), { recursive: true });
    await Bun.write(join(tmpRoot, ".git", "HEAD"), "ref: refs/heads/main\n");

    expect(await isGitBoundary(tmpRoot)).toBe(true);
  });

  test("true for a file-style repo (worktree/submodule gitdir pointer)", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-gitboundary-"));
    await Bun.write(join(tmpRoot, ".git"), "gitdir: /elsewhere/.git/worktrees/foo\n");

    expect(await isGitBoundary(tmpRoot)).toBe(true);
  });

  test("false when no .git present", async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "samecmd-gitboundary-"));

    expect(await isGitBoundary(tmpRoot)).toBe(false);
  });
});
