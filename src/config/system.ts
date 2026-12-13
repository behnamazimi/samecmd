import { resolve, dirname } from "node:path";
import { mkdir, rename } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { log } from "../cli-ui";

export interface SystemConfig {
  list_on_enter?: boolean;
  enabled?: boolean;
  expose_scripts?: boolean;
  ignored_dirs?: string[];
}

export type SystemConfigKey = "enabled" | "list_on_enter" | "expose_scripts";

export const SYSTEM_CONFIG_SCHEMA: Record<
  SystemConfigKey,
  { description: string; type: "boolean"; default: boolean }
> = {
  enabled: {
    description: "Turn samecmd off without touching your shell config",
    type: "boolean",
    default: true,
  },
  list_on_enter: {
    description: "Print available commands when entering a project (cd or new terminal)",
    type: "boolean",
    default: false,
  },
  expose_scripts: {
    description: "Expose project scripts/targets outside the common command set as bare commands",
    type: "boolean",
    default: false,
  },
};

/** A samecmd state file (config.yml, trust.json) that can't be safely rewritten. */
export class ConfigFileError extends Error {}

export function getSystemConfigDir(): string {
  const xdgConfigHome = Bun.env["XDG_CONFIG_HOME"] || resolve(Bun.env["HOME"] ?? "~", ".config");
  return resolve(xdgConfigHome, "samecmd");
}

export function getSystemConfigPath(): string {
  return resolve(getSystemConfigDir(), "config.yml");
}

/** Write to a sibling temp file and rename over the target, so a reader never sees a torn file. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await Bun.write(tmp, content);
  await rename(tmp, path);
}

/** Parses config.yml, keeping only well-typed values. Throws ConfigFileError if it isn't valid YAML. */
async function readSystemConfig(): Promise<{ config: SystemConfig; dropped: string[] }> {
  const file = Bun.file(getSystemConfigPath());
  if (!(await file.exists())) return { config: {}, dropped: [] };

  const content = await file.text();
  if (!content.trim()) return { config: {}, dropped: [] };

  let raw: unknown;
  try {
    raw = Bun.YAML.parse(content);
  } catch (e) {
    throw new ConfigFileError(
      `${getSystemConfigPath()} is not valid YAML (${e instanceof Error ? e.message : String(e)}).`,
    );
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigFileError(`${getSystemConfigPath()} must be a YAML mapping.`);
  }

  const data = raw as Record<string, unknown>;
  const config: SystemConfig = {};
  const dropped: string[] = [];
  for (const key of Object.keys(SYSTEM_CONFIG_SCHEMA) as SystemConfigKey[]) {
    if (data[key] === undefined) continue;
    if (typeof data[key] === "boolean") config[key] = data[key];
    else dropped.push(key);
  }
  if (data.ignored_dirs !== undefined) {
    const dirs = Array.isArray(data.ignored_dirs) ? data.ignored_dirs : [];
    config.ignored_dirs = dirs.filter((d): d is string => typeof d === "string");
    if (config.ignored_dirs.length !== dirs.length || !Array.isArray(data.ignored_dirs)) {
      dropped.push("ignored_dirs");
    }
  }
  return { config, dropped };
}

/** Lenient read for everyday use: a broken file is reported on stderr and treated as defaults. */
export async function loadSystemConfig(): Promise<SystemConfig> {
  try {
    const { config, dropped } = await readSystemConfig();
    if (dropped.length > 0) {
      log.warn(
        `ignoring invalid value(s) in ${getSystemConfigPath()}: ${dropped.join(", ")}`,
        "Fix them with 'samecmd config <key> <value>' / 'samecmd ignore', or edit the file.",
      );
    }
    return config;
  } catch (e) {
    if (!(e instanceof ConfigFileError)) throw e;
    log.warn(`${e.message} Using defaults.`, "Fix or delete the file to clear this warning.");
    return {};
  }
}

/** Strict read before a write: never rewrite (and so wipe) a file we couldn't parse. */
async function loadSystemConfigForWrite(): Promise<SystemConfig> {
  try {
    return (await readSystemConfig()).config;
  } catch (e) {
    if (e instanceof ConfigFileError) {
      throw new ConfigFileError(`${e.message} Fix or delete it, then try again.`);
    }
    throw e;
  }
}

/** Parses a boolean config value; null when it isn't one. */
export function parseBooleanValue(raw: string): boolean | null {
  const value = raw.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  return null;
}

export async function setSystemConfigKey(key: SystemConfigKey, value: boolean): Promise<void> {
  const config = await loadSystemConfigForWrite();
  config[key] = value;
  await writeSystemConfig(config);
}

export function serializeSystemConfig(config: SystemConfig): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`${key}:`);
      // JSON strings are valid YAML scalars, so `: `, ` #`, quotes etc. survive a round trip.
      for (const item of value) lines.push(`  - ${JSON.stringify(item)}`);
    } else {
      lines.push(`${key}: ${value}`);
    }
  }
  return lines.join("\n") + "\n";
}

async function writeSystemConfig(config: SystemConfig): Promise<void> {
  await writeFileAtomic(getSystemConfigPath(), serializeSystemConfig(config));
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The ignore-list entry covering `dir`: `dir` itself, or the project root it belongs
 * to — so `cd src/` inside an ignored project stays ignored, while a monorepo package
 * with its own root stays active when only the monorepo root is ignored.
 */
export function findIgnoringEntry(
  dir: string,
  config: SystemConfig,
  projectRoot: string | null,
): string | null {
  if (!config.ignored_dirs || config.ignored_dirs.length === 0) return null;
  const targets = new Set([canonicalPath(dir)]);
  if (projectRoot) targets.add(canonicalPath(projectRoot));
  return config.ignored_dirs.find((entry) => targets.has(canonicalPath(entry))) ?? null;
}

export function isDirectoryIgnored(
  dir: string,
  config: SystemConfig,
  projectRoot: string | null = null,
): boolean {
  return findIgnoringEntry(dir, config, projectRoot) !== null;
}

export async function addIgnoredDir(dir: string): Promise<void> {
  const config = await loadSystemConfigForWrite();
  const existing = config.ignored_dirs ?? [];
  if (existing.some((d) => canonicalPath(d) === canonicalPath(dir))) return;
  config.ignored_dirs = [...existing, dir];
  await writeSystemConfig(config);
}

export async function removeIgnoredDir(dir: string): Promise<void> {
  const config = await loadSystemConfigForWrite();
  const existing = config.ignored_dirs ?? [];
  config.ignored_dirs = existing.filter((d) => canonicalPath(d) !== canonicalPath(dir));
  await writeSystemConfig(config);
}
