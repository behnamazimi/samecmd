import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";

export interface SystemConfig {
  list_on_enter?: boolean;
  disabled?: boolean;
  expose_scripts?: boolean;
  ignored_dirs?: string[];
}

export type SystemConfigKey = "list_on_enter" | "disabled" | "expose_scripts";

export const SYSTEM_CONFIG_SCHEMA: Record<
  SystemConfigKey,
  { description: string; type: "boolean"; default: boolean }
> = {
  list_on_enter: {
    description: "Print available commands when entering a project (cd or new terminal)",
    type: "boolean",
    default: false,
  },
  disabled: {
    description: "Disable samecmd entirely without removing the shell hook",
    type: "boolean",
    default: false,
  },
  expose_scripts: {
    description: "Expose project scripts/targets outside the common command set as bare commands",
    type: "boolean",
    default: false,
  },
};

export function getSystemConfigDir(): string {
  const xdgConfigHome = Bun.env["XDG_CONFIG_HOME"] || resolve(Bun.env["HOME"] ?? "~", ".config");
  return resolve(xdgConfigHome, "samecmd");
}

export function getSystemConfigPath(): string {
  return resolve(getSystemConfigDir(), "config.yml");
}

export async function loadSystemConfig(): Promise<SystemConfig> {
  const file = Bun.file(getSystemConfigPath());

  if (!(await file.exists())) return {};

  try {
    const content = await file.text();
    if (!content.trim()) return {};
    return (Bun.YAML.parse(content) as SystemConfig) ?? {};
  } catch {
    return {};
  }
}

export async function setSystemConfigKey(key: SystemConfigKey, rawValue: string): Promise<void> {
  const config = await loadSystemConfig();
  const schema = SYSTEM_CONFIG_SCHEMA[key];

  if (schema.type === "boolean") {
    config[key] = rawValue === "true" || rawValue === "1" || rawValue === "yes";
  }

  await writeSystemConfig(config);
}

async function writeSystemConfig(config: SystemConfig): Promise<void> {
  const configPath = getSystemConfigPath();
  await mkdir(resolve(configPath, ".."), { recursive: true });

  const lines: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`${key}:`);
      for (const item of value) {
        lines.push(`  - ${item}`);
      }
    } else {
      lines.push(`${key}: ${value}`);
    }
  }

  await Bun.write(configPath, lines.join("\n") + "\n");
}

export function isDirectoryIgnored(dir: string, config: SystemConfig): boolean {
  if (!config.ignored_dirs || config.ignored_dirs.length === 0) return false;
  return config.ignored_dirs.includes(dir);
}

export async function addIgnoredDir(dir: string): Promise<void> {
  const config = await loadSystemConfig();
  const existing = config.ignored_dirs ?? [];
  if (existing.includes(dir)) return;
  config.ignored_dirs = [...existing, dir];
  await writeSystemConfig(config);
}

export async function removeIgnoredDir(dir: string): Promise<void> {
  const config = await loadSystemConfig();
  const existing = config.ignored_dirs ?? [];
  config.ignored_dirs = existing.filter((d) => d !== dir);
  await writeSystemConfig(config);
}
