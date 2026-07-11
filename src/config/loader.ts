import { CONFIG_FILENAMES } from "../constants";
import { isGitBoundary, walkUpUntil } from "../walk-up";

export interface CommandConfig {
  cmd?: string;
  description?: string;
}

export interface SameCmdConfig {
  commands?: Record<string, string | CommandConfig>;
}

export interface LoadedConfig {
  configPath: string | null;
  config: SameCmdConfig | null;
  /** Raw file contents — used to hash for the trust check. Null when no file was found. */
  content: string | null;
  error: string | null;
}

export async function loadConfig(startDir?: string): Promise<LoadedConfig> {
  const cwd = startDir || process.cwd();

  const configPath = await findConfigFile(cwd);
  if (!configPath) {
    return {
      configPath: null,
      config: null,
      content: null,
      error: null,
    };
  }

  try {
    const content = await Bun.file(configPath).text();

    if (!content.trim()) {
      return {
        configPath,
        config: { commands: {} },
        content,
        error: null,
      };
    }

    const parsed = Bun.YAML.parse(content) as SameCmdConfig;

    return {
      configPath,
      config: parsed || { commands: {} },
      content,
      error: null,
    };
  } catch (err) {
    return {
      configPath,
      config: null,
      content: null,
      error: err instanceof Error ? err.message : "Unknown error parsing YAML",
    };
  }
}

async function findConfigFile(startDir: string): Promise<string | null> {
  return walkUpUntil(
    startDir,
    async (dir) => {
      for (const filename of CONFIG_FILENAMES) {
        const configPath = `${dir}/${filename}`;
        if (await Bun.file(configPath).exists()) return configPath;
      }
      return null;
    },
    { stopAt: isGitBoundary },
  );
}

export function normalizeCommandConfig(value: string | CommandConfig): {
  cmd: string;
  description?: string;
} {
  if (typeof value === "string") {
    return { cmd: value };
  }
  if (value.cmd) {
    return {
      cmd: value.cmd,
      description: value.description,
    };
  }
  throw new Error("Invalid command config: must have 'cmd' field or be a string");
}
