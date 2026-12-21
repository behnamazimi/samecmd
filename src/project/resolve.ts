import { detectProject } from "../detector/index";
import { loadConfig, normalizeCommandConfig } from "../config/loader";
import {
  evaluateTrustSource,
  type EvaluatedTrustSource,
  type TrustSourceEntry,
} from "../trust/source";
import {
  COMMAND_CATALOG,
  getAllPackageJsonScripts,
  isTaskRunner,
  readTaskFile,
  taskFileTargetMap,
  type StackType,
} from "../detector/stacks";
import { readJsonScripts } from "../detector/adapt";
import { formatWarning } from "../cli-ui";
import { loadSystemConfig, type SystemConfig } from "../config/system";

const CONFIG_COMMAND_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** Script command names may also use `:` and `/` (npm's `test:e2e`-style namespacing) —
 * verified safe as bash/zsh function-name characters and as non-metacharacters against
 * activate.ts's unquoted `function ${name}() {...}` interpolation. Everything else
 * follows the same charset samecmd.yml commands already require. */
const SCRIPT_COMMAND_NAME_PATTERN = /^[a-zA-Z0-9_:/-]+$/;

export interface ResolvedCommand {
  name: string;
  cmd: string;
  description?: string;
  /** Display grouping: "common" (from the stack's catalog) or "custom" (samecmd.yml or a project script). */
  source: "common" | "custom";
  /** Where this command's definition actually came from — drives which trust gate applies. */
  origin: "catalog" | "config" | "script";
  /** Set when a catalog command's cmd body was replaced by samecmd.yml (still displays as "common"). */
  overridden?: boolean;
  /** The underlying script/target body, shown in the script-command trust prompt. */
  body?: string;
}

export interface ProjectContext {
  projectRoot: string | null;
  stackName: string | null;
  indicator: string | null;
  commands: ResolvedCommand[];
  warnings: string[];
  allIndicators: Array<{ indicator: string; stack: StackType }>;
  hasConfig: boolean;
  configPath: string | null;
  /** samecmd.yml's trust source — evaluated trust state plus accepted/skipped commands; null when it has no commands. */
  configSource: EvaluatedTrustSource | null;
  /** This project's package.json/task file scripts trust source; null when disabled or none exist. */
  scriptsSource: EvaluatedTrustSource | null;
}

export interface ResolveOptions {
  /**
   * Include samecmd.yml commands even when the file isn't trusted. Callers that
   * gate execution themselves (activate registers the functions; run prompts
   * before executing) pass this so distrusted commands are still known/registered.
   * `configSource.trust` always reflects the real state regardless.
   */
  includeDistrusted?: boolean;
  /** Whether the `expose_scripts` user config is on — gates project script discovery. */
  scriptsEnabled?: boolean;
}

interface ScriptCommandsSource {
  label: string;
  path: string;
  /** Name → script body (or the runner invocation, for task files). */
  entries: Record<string, string>;
  /**
   * What trust is pinned to: package.json's script bodies, or the whole task file —
   * a recipe edit must re-prompt even though the target names didn't change.
   */
  trustContent: string;
  buildCmd: (name: string) => string;
}

/** Reads the script-command source for a common stack, or null if that stack has none. */
async function scriptCommandsSource(
  stack: StackType,
  projectRoot: string,
): Promise<ScriptCommandsSource | null> {
  if (stack.startsWith("node-")) {
    const pm = stack.slice("node-".length);
    const entries = await getAllPackageJsonScripts(projectRoot);
    return {
      label: "package.json",
      path: `${projectRoot}/package.json`,
      entries,
      trustContent: JSON.stringify(entries),
      buildCmd: (name) => `${pm} run ${name}`,
    };
  }
  if (isTaskRunner(stack)) {
    const file = await readTaskFile(stack, projectRoot);
    if (!file) return null;
    return {
      label: { make: "makefile", just: "justfile", task: "Taskfile" }[stack],
      path: file.path,
      entries: taskFileTargetMap(stack, file.text),
      trustContent: file.text,
      buildCmd: (name) => `${stack} ${name}`,
    };
  }
  const scripts = await readJsonScripts(stack, projectRoot);
  if (!scripts) return null;
  return {
    label: scripts.file,
    path: `${projectRoot}/${scripts.file}`,
    entries: scripts.entries,
    trustContent: JSON.stringify(scripts.entries),
    buildCmd: (name) => `${scripts.runner} ${name}`,
  };
}

export async function resolveProject(
  startDir?: string,
  opts: ResolveOptions = {},
): Promise<ProjectContext> {
  const common = await detectProject(startDir);
  const configResult = await loadConfig(startDir);

  const warnings = [...common.warnings];

  if (configResult.error) {
    warnings.push(
      formatWarning(
        "samecmd.yml has a syntax error and was ignored.",
        "Run 'samecmd why' for details.",
      ),
    );
  }

  if (!common.projectRoot) {
    return {
      projectRoot: null,
      stackName: null,
      indicator: null,
      commands: [],
      warnings,
      allIndicators: [],
      hasConfig: false,
      configPath: null,
      configSource: null,
      scriptsSource: null,
    };
  }

  const commandMap = new Map<string, ResolvedCommand>();

  for (const commonCmd of common.commands) {
    commandMap.set(commonCmd.name, {
      name: commonCmd.name,
      cmd: commonCmd.cmd,
      source: "common",
      origin: "catalog",
    });
  }

  const configCommands = configResult.config?.commands;
  const configEntries = configCommands ? Object.entries(configCommands) : [];

  let configSource: EvaluatedTrustSource | null = null;
  if (configEntries.length > 0 && configResult.configPath && configResult.content !== null) {
    // Normalization happens before the trust check so it stays origin-specific to
    // resolve.ts (YAML shape), while builtin/name validation is shared.
    const normalizedByName = new Map<string, { cmd: string; description?: string }>();
    const trustEntries: TrustSourceEntry[] = [];
    for (const [name, value] of configEntries) {
      try {
        const normalized = normalizeCommandConfig(value);
        normalizedByName.set(name, normalized);
        trustEntries.push({ name, cmd: normalized.cmd });
      } catch (err) {
        warnings.push(
          `[samecmd] Warning: Invalid config for '${name}' - ${err instanceof Error ? err.message : "unknown error"}`,
        );
      }
    }

    configSource = await evaluateTrustSource({
      origin: "config",
      label: "samecmd.yml",
      path: configResult.configPath,
      content: configResult.content,
      namePattern: CONFIG_COMMAND_NAME_PATTERN,
      entries: trustEntries,
    });
    warnings.push(...configSource.skipped.map((s) => s.warning));

    // Commands defined in samecmd.yml run arbitrary shell. They're applied when the
    // file is trusted, or when the caller opts in via includeDistrusted (activate, run,
    // list, why) and gates execution itself — `run` prompts before executing, and
    // refuses outright for a `blocked` (explicitly distrusted) config. Distrusted
    // commands stay visible so typing one explains why it won't run.
    if (configSource.trust === "trusted" || opts.includeDistrusted === true) {
      for (const entry of configSource.accepted) {
        const normalized = normalizedByName.get(entry.name)!;
        const existing = commandMap.get(entry.name);
        commandMap.set(entry.name, {
          name: entry.name,
          cmd: normalized.cmd,
          description: normalized.description,
          source: existing ? "common" : "custom",
          origin: "config",
          overridden: existing ? true : undefined,
        });
      }
    }
  }

  let scriptsSource: EvaluatedTrustSource | null = null;

  if (opts.scriptsEnabled && common.detectedStack) {
    const source = await scriptCommandsSource(common.detectedStack, common.projectRoot);
    if (source && Object.keys(source.entries).length > 0) {
      // Commons (catalog/yml) win over same-named scripts — filtered out before the
      // trust check entirely, so a shadowed script never appears in accepted/skipped.
      const candidateEntries: TrustSourceEntry[] = Object.entries(source.entries)
        .filter(([name]) => !commandMap.has(name))
        .map(([name, body]) => ({ name, cmd: source.buildCmd(name), body }));

      scriptsSource = await evaluateTrustSource({
        origin: "script",
        label: source.label,
        path: source.path,
        content: source.trustContent,
        namePattern: SCRIPT_COMMAND_NAME_PATTERN,
        entries: candidateEntries,
      });
      warnings.push(...scriptsSource.skipped.map((s) => s.warning));

      if (scriptsSource.trust === "trusted" || opts.includeDistrusted === true) {
        for (const entry of scriptsSource.accepted) {
          commandMap.set(entry.name, {
            name: entry.name,
            cmd: entry.cmd,
            body: entry.body,
            source: "custom",
            origin: "script",
          });
        }
      }
    }
  }

  const sortOrder = new Map<string, number>(COMMAND_CATALOG.map((c) => [c.name, c.sortOrder]));
  const commands = Array.from(commandMap.values()).sort((a, b) => {
    const ai = sortOrder.get(a.name) ?? Infinity;
    const bi = sortOrder.get(b.name) ?? Infinity;
    if (ai !== bi) return ai - bi;
    return a.name.localeCompare(b.name);
  });

  return {
    projectRoot: common.projectRoot,
    stackName: common.stackName,
    indicator: common.indicator,
    commands,
    warnings,
    allIndicators: common.allIndicators,
    hasConfig: configResult.configPath !== null,
    configPath: configResult.configPath,
    configSource,
    scriptsSource,
  };
}

/** Shared setup for CLI/runner/activate call sites: loads system config, then
 * resolves the project with the standard includeDistrusted/scriptsEnabled options. */
export async function loadProjectContext(
  startDir?: string,
): Promise<{ context: ProjectContext; systemConfig: SystemConfig }> {
  const systemConfig = await loadSystemConfig();
  const context = await resolveProject(startDir, {
    includeDistrusted: true,
    scriptsEnabled: systemConfig.expose_scripts === true,
  });
  return { context, systemConfig };
}
