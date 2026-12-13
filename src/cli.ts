#!/usr/bin/env bun

import { defineCommand, runMain } from "citty";
import { generateInitScript, type ShellType } from "./shell/init";
import { generateActivateScript } from "./shell/activate";
import { parseRunArgs, runCommand } from "./runner/index";
import { runSetup, runTeardown } from "./shell/setup";
import { runUpgrade } from "./upgrade/index";
import { loadProjectContext } from "./project/resolve";
import { detectProject } from "./detector/index";
import { activeTrustSources } from "./trust/source";
import { getVersion } from "./constants";
import {
  out,
  err,
  log,
  output,
  formatDetectionInfo,
  renderCommandTable,
  renderWhyOutput,
} from "./cli-ui";
import {
  loadSystemConfig,
  setSystemConfigKey,
  getSystemConfigPath,
  addIgnoredDir,
  removeIgnoredDir,
  isDirectoryIgnored,
  findIgnoringEntry,
  parseBooleanValue,
  ConfigFileError,
  SYSTEM_CONFIG_SCHEMA,
  type SystemConfigKey,
} from "./config/system";

/** Runs a config/trust write, turning a refused write into an error message instead of a stack trace. */
async function writeOrExit(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (e) {
    if (!(e instanceof ConfigFileError)) throw e;
    log.error(e.message);
    process.exit(1);
  }
}

const setupCommand = defineCommand({
  meta: {
    name: "setup",
    description: "Add the samecmd hook to your zsh or bash rc file",
  },
  async run() {
    await runSetup();
  },
});

async function runInternalCommand(argv: string[]): Promise<boolean> {
  const sub = argv[2];
  if (sub === "init") {
    const shell = argv[3];
    if (shell !== "zsh" && shell !== "bash") {
      log.error(`Unsupported shell: ${shell ?? "(none)"}`, "Supported shells: zsh, bash");
      process.exit(1);
    }
    output(generateInitScript(shell as ShellType));
    return true;
  }
  if (sub === "activate") {
    const startup = Bun.env._SAMECMD_STARTUP === "1";
    output(await generateActivateScript(startup));
    return true;
  }
  if (sub === "teardown") {
    await runTeardown();
    return true;
  }
  if (sub === "run") {
    const commandName = argv[3];
    if (!commandName) {
      log.error("Usage: samecmd run <command> [args...]");
      process.exit(1);
    }
    const { args, dryRun } = parseRunArgs(argv.slice(4));
    const exitCode = await runCommand(commandName, args, dryRun);
    process.exit(exitCode);
  }
  return false;
}

const listCommand = defineCommand({
  meta: {
    name: "list",
    description: "List available commands in current project",
  },
  async run() {
    const { context, systemConfig } = await loadProjectContext();
    if (!context.projectRoot) {
      output(out.dim("No project found in current directory."));
      return;
    }
    output(out.cyan("samecmd common: ") + out.dim(formatDetectionInfo(context)));
    output();
    if (context.commands.length === 0) {
      output(out.dim("  No commands available."));
      return;
    }
    output(renderCommandTable(context.commands, context.configSource, context.scriptsSource));
    if (isDirectoryIgnored(process.cwd(), systemConfig, context.projectRoot)) {
      log.note("\n  This directory is ignored — commands are not active.");
      log.note('  Run: "samecmd ignore remove" to unignore this directory.');
    }
  },
});

const whyCommand = defineCommand({
  meta: {
    name: "why",
    description: "Explain which indicators were found and how commands were resolved",
  },
  async run() {
    const [common, { context, systemConfig }] = await Promise.all([
      detectProject(),
      loadProjectContext(),
    ]);
    if (!common.projectRoot) {
      output(out.dim("No project found in current directory."));
      return;
    }
    output(renderWhyOutput(common, context));
    if (isDirectoryIgnored(process.cwd(), systemConfig, context.projectRoot)) {
      log.note("\n  This directory is ignored — commands are not active.");
      log.note('  Run: "samecmd ignore remove" to unignore this directory.');
    }
  },
});

const configGetCommand = defineCommand({
  meta: { name: "get", description: "Get a config value" },
  args: {
    key: { type: "positional", description: "Config key", required: true },
  },
  async run({ args }) {
    const key = args.key as string;
    if (!(key in SYSTEM_CONFIG_SCHEMA)) {
      log.error(
        `Unknown config key: ${key}`,
        `Known keys: ${Object.keys(SYSTEM_CONFIG_SCHEMA).join(", ")}`,
      );
      process.exit(1);
    }
    const config = await loadSystemConfig();
    const schema = SYSTEM_CONFIG_SCHEMA[key as SystemConfigKey];
    const value = config[key as SystemConfigKey] ?? schema.default;
    output(`${key} = ${value}`);
  },
});

const configSetCommand = defineCommand({
  meta: { name: "set", description: "Set a config value" },
  args: {
    key: { type: "positional", description: "Config key", required: true },
    value: { type: "positional", description: "Value to set", required: true },
  },
  async run({ args }) {
    const key = args.key as string;
    const value = args.value as string;
    if (!(key in SYSTEM_CONFIG_SCHEMA)) {
      log.error(
        `Unknown config key: ${key}`,
        `Known keys: ${Object.keys(SYSTEM_CONFIG_SCHEMA).join(", ")}`,
      );
      process.exit(1);
    }
    const parsed = parseBooleanValue(value);
    if (parsed === null) {
      log.error(`Invalid value for ${key}: ${value}`, "Use true or false.");
      process.exit(1);
    }
    await writeOrExit(() => setSystemConfigKey(key as SystemConfigKey, parsed));
    const config = await loadSystemConfig();
    const resolved = config[key as SystemConfigKey];
    log.success(`${key} = ${resolved}`);
    if (key === "disabled" && resolved === true) {
      log.note(
        '  Shell functions will be removed on next cd, or run: eval "$(samecmd activate)" to apply now, or restart your shell.',
      );
    }
  },
});

const configListCommand = defineCommand({
  meta: { name: "list", description: "List all config values" },
  async run() {
    const config = await loadSystemConfig();
    output(out.cyan(`Config: ${getSystemConfigPath()}`));
    output();
    for (const [key, schema] of Object.entries(SYSTEM_CONFIG_SCHEMA) as [
      SystemConfigKey,
      (typeof SYSTEM_CONFIG_SCHEMA)[SystemConfigKey],
    ][]) {
      const value = config[key] ?? schema.default;
      const valueStr = out.green(String(value));
      const defaultMark = config[key] === undefined ? out.dim(" (default)") : "";
      output(`  ${key.padEnd(16)} ${valueStr}${defaultMark}  ${out.dim(schema.description)}`);
    }
  },
});

const configCommand = defineCommand({
  meta: { name: "config", description: "Manage samecmd user configuration" },
  subCommands: {
    get: configGetCommand,
    set: configSetCommand,
    list: configListCommand,
  },
});

const ignoreAddCommand = defineCommand({
  meta: { name: "add", description: "Ignore a directory (defaults to current directory)" },
  args: {
    path: { type: "positional", description: "Directory path to ignore", required: false },
  },
  async run({ args }) {
    const { resolve: resolvePath } = await import("node:path");
    const dir = resolvePath(args.path ?? process.cwd());
    await writeOrExit(() => addIgnoredDir(dir));
    log.success(`Ignored: ${dir}`);
    log.note('  Run: eval "$(samecmd activate)" to apply now, or restart your shell.');
  },
});

const ignoreRemoveCommand = defineCommand({
  meta: {
    name: "remove",
    description: "Remove a directory from the ignore list (defaults to current directory)",
  },
  args: {
    path: { type: "positional", description: "Directory path to unignore", required: false },
  },
  async run({ args }) {
    const { resolve: resolvePath } = await import("node:path");
    let dir = resolvePath(args.path ?? process.cwd());
    if (!args.path) {
      // From inside an ignored project, unignore that project's root entry.
      const config = await loadSystemConfig();
      dir = findIgnoringEntry(dir, config, (await detectProject(dir)).projectRoot) ?? dir;
    }
    await writeOrExit(() => removeIgnoredDir(dir));
    log.success(`Removed from ignore list: ${dir}`);
    log.note('  Run: eval "$(samecmd activate)" to apply now, or restart your shell.');
  },
});

const ignoreListCommand = defineCommand({
  meta: { name: "list", description: "List ignored directories" },
  async run() {
    const config = await loadSystemConfig();
    const dirs = config.ignored_dirs ?? [];
    if (dirs.length === 0) {
      output(out.dim("No directories are ignored."));
      return;
    }
    output(out.cyan(`Ignored directories (${dirs.length}):`));
    for (const dir of dirs) {
      output(`  ${dir}`);
    }
  },
});

const ignoreCommand = defineCommand({
  meta: { name: "ignore", description: "Manage directories where samecmd should not activate" },
  subCommands: {
    add: ignoreAddCommand,
    remove: ignoreRemoveCommand,
    list: ignoreListCommand,
  },
});

const trustCommand = defineCommand({
  meta: {
    name: "trust",
    description: "Trust this project's samecmd.yml and custom scripts",
  },
  args: {
    yes: { type: "boolean", description: "Skip the confirmation prompt", default: false },
  },
  async run({ args }) {
    const { loadConfig } = await import("./config/loader");
    const { trustConfig } = await import("./config/trust");

    const cfg = await loadConfig();
    if (cfg.error) {
      log.error("samecmd.yml has a syntax error and cannot be trusted.", cfg.error);
    }

    const { context } = await loadProjectContext();

    const sources = activeTrustSources(context);

    if (sources.length === 0) {
      log.note("No samecmd.yml or custom scripts to trust in this project.");
      return;
    }

    const pending = sources.filter((s) => s.trust !== "trusted");
    for (const s of sources) {
      if (s.trust === "trusted") log.success(`Already trusted (unchanged): ${s.path}`);
    }

    if (pending.length === 0) return;

    for (const source of pending) {
      log.line();
      log.line(err.cyan(`${source.label} — ${source.path}`));
      if (source.trust === "changed") {
        log.line(err.yellow("  contents changed since you last trusted it"));
      }
      log.line();
      if (source.accepted.length === 0) {
        log.note("No commands to trust (all skipped by collision/name rules).");
        continue;
      }
      log.line("This will enable the following commands:");
      for (const entry of source.accepted) {
        log.line(`  ${err.green(entry.name.padEnd(12))} ${err.dim(entry.body ?? entry.cmd)}`);
      }
    }
    log.line();

    let approved = args.yes as boolean;
    if (!approved) approved = confirm("Trust this project?");
    if (!approved) {
      log.note("Not trusted. Custom commands remain disabled.");
      return;
    }

    for (const source of pending) {
      await writeOrExit(() => trustConfig(source.path, source.content));
      log.success(`Trusted: ${source.path}`);
    }
  },
});

const distrustCommand = defineCommand({
  meta: {
    name: "distrust",
    description: "Refuse this project's samecmd.yml and custom scripts, and stop asking",
  },
  async run() {
    const { distrustConfig } = await import("./config/trust");

    const { context } = await loadProjectContext();

    const sources = activeTrustSources(context);

    for (const source of sources) {
      await writeOrExit(() => distrustConfig(source.path));
      log.success(`Distrusted: ${source.path}`);
    }

    if (sources.length === 0) {
      log.note("No samecmd.yml or custom scripts to distrust in this project.");
      return;
    }

    log.note("  Distrusted commands are refused without asking.");
    log.note("  Run 'samecmd trust' to allow them again.");
  },
});

const upgradeCommand = defineCommand({
  meta: {
    name: "upgrade",
    description: "Install the latest samecmd release (or a given version), checksum-verified",
  },
  args: {
    version: {
      type: "positional",
      description: "Version to install, e.g. 0.2.0 (default: latest)",
      required: false,
    },
  },
  async run({ args }) {
    process.exit(await runUpgrade(args.version as string | undefined));
  },
});

const main = defineCommand({
  meta: {
    name: "samecmd",
    version: getVersion(),
    description: "Same commands (dev, test, build, …) in every project, whatever the stack",
  },
  subCommands: {
    setup: setupCommand,
    list: listCommand,
    why: whyCommand,
    trust: trustCommand,
    distrust: distrustCommand,
    config: configCommand,
    ignore: ignoreCommand,
    upgrade: upgradeCommand,
  },
});

if (!(await runInternalCommand(process.argv))) {
  runMain(main);
}
