import type { ProjectContext } from "./project/resolve";
import type { DetectionResult } from "./detector/types";
import type { EvaluatedTrustSource } from "./trust/source";
import type { TrustState } from "./config/trust";
import { STACK_DEFINITIONS, sortByPriority } from "./detector/stacks";
import { MAX_CMD_DISPLAY_LENGTH } from "./constants";

// ── Channels ────────────────────────────────────────────────────────────────
//
// samecmd emits two kinds of thing, and the distinction is load-bearing:
//
//   output(...)  →  stdout.  The *result* the caller asked for: shell code that
//                   gets `eval`'d (init/activate), the dry-run command, config
//                   values, and the list/why/config tables. stdout must stay
//                   pristine for the eval paths, so this is the ONLY function
//                   that writes to it.
//
//   log.*(...)   →  stderr.  Everything samecmd says *about* the process:
//                   errors, warnings, notes, success confirmations, prompts.
//                   These physically cannot touch stdout, so a stray nudge can
//                   never corrupt the `eval`'d shell code.
//
// Colour is decided per stream: content bound for stdout is styled with `out`,
// content bound for stderr with `err`. (A single global keyed off stdout.isTTY
// mis-colours stderr whenever the two streams diverge, e.g. `samecmd why > f`.)

function makePalette(isTTY: boolean) {
  const useColor =
    !Bun.env["NO_COLOR"] &&
    Bun.env["FORCE_COLOR"] !== "0" &&
    (Bun.env["FORCE_COLOR"] !== undefined || isTTY);
  const ansi = (code: string, text: string) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    cyan: (text: string) => ansi("36", text),
    green: (text: string) => ansi("32", text),
    yellow: (text: string) => ansi("33", text),
    red: (text: string) => ansi("31", text),
    dim: (text: string) => ansi("2", text),
  };
}

/** Palette for content written to stdout (via `output`). */
export const out = makePalette(process.stdout.isTTY);
/** Palette for content written to stderr (via `log.*`). */
export const err = makePalette(process.stderr.isTTY);

export interface Writer {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

export const processWriter: Writer = {
  writeStdout: (text) => process.stdout.write(text),
  writeStderr: (text) => process.stderr.write(text),
};

let activeWriter: Writer = processWriter;

/** Test-only: swap the writer, returns a restore function. */
export function setWriter(writer: Writer): () => void {
  const previous = activeWriter;
  activeWriter = writer;
  return () => {
    activeWriter = previous;
  };
}

/** Write a result line to stdout. The only function that writes to stdout. */
export function output(text = ""): void {
  activeWriter.writeStdout(text + "\n");
}

/** Diagnostics — always stderr, so they can never pollute the `eval`'d stdout. */
export const log = {
  /** A uncommon, pre-styled line (or blank line) to stderr. */
  line(text = ""): void {
    activeWriter.writeStderr(text + "\n");
  },
  error(message: string, detail?: string): void {
    log.line(`${err.red("[samecmd]")} ${message}`);
    if (detail) log.line(err.dim(`          ${detail}`));
  },
  warn(message: string, detail?: string): void {
    log.line(`${err.yellow("[samecmd]")} ${err.yellow("Warning:")} ${message}`);
    if (detail) log.line(err.dim(`          ${detail}`));
  },
  note(message: string): void {
    log.line(err.dim(message));
  },
  success(message: string): void {
    log.line(`${err.green("✓")} ${message}`);
  },
};

// ── Formatters (pure — return strings for a known destination) ────────────────

/** Warning string stored in `context.warnings`; surfaced by `why` on stdout. */
export function formatWarning(message: string, detail?: string): string {
  const lines = [`${out.yellow("[samecmd]")} ${out.yellow("Warning:")} ${message}`];
  if (detail) {
    lines.push(out.dim(`          ${detail}`));
  }
  return lines.join("\n");
}

/** Note string stored in `context.warnings`; surfaced by `why` on stdout. */
export function formatNote(message: string): string {
  return `${out.dim("[samecmd]")} ${out.dim("Note:")} ${message}`;
}

/**
 * The run banner — emitted to stderr by the runner, so styled with `err`. Shows the
 * resolved command (`→ pnpm test`), first line only for a multi-line samecmd.yml body.
 */
export function formatRunHeader(version: string, command: string): string {
  const [first, ...rest] = command.split("\n");
  const shown = rest.length > 0 ? `${first} …` : first!;
  return `${err.dim("samecmd")} ${err.dim(`v${version}`)} ${err.dim("→")} ${err.cyan(shown)}`;
}

export function formatDetectionInfo(context: ProjectContext): string {
  if (context.allIndicators.length === 0) return "no stack detected";

  const parts = context.allIndicators.map((ind) => {
    const stackName =
      STACK_DEFINITIONS[ind.stack as keyof typeof STACK_DEFINITIONS]?.name ?? ind.stack;
    return `${stackName} (${ind.indicator})`;
  });

  const base = parts.join(", ");
  return context.hasConfig ? `${base} + custom config` : base;
}

function formatHeader(label: string, value: string): string {
  return `${out.cyan(label)} ${value}`;
}

/**
 * Human phrase for why a samecmd.yml isn't trusted (empty once trusted).
 * `blocked` (answered "never") still gets a reason here: the command is
 * listed, flagged, and refused on run.
 */
export function trustReason(trust: TrustState): string {
  switch (trust) {
    case "changed":
      return "changed since trusted";
    case "blocked":
      return "set to never run";
    case "distrusted":
      return "not trusted";
    default:
      return "";
  }
}

/**
 * One combined trust warning covering both samecmd.yml and project-script trust —
 * the two are independent trust decisions, but `list`/`why` show a single line so
 * the user isn't told about the same underlying situation twice.
 */
export function formatTrustWarning(context: {
  configSource: EvaluatedTrustSource | null;
  scriptsSource: EvaluatedTrustSource | null;
}): string {
  const affected: string[] = [];
  if (context.configSource && context.configSource.trust !== "trusted") {
    affected.push(context.configSource.label);
  }
  if (context.scriptsSource && context.scriptsSource.trust !== "trusted") {
    affected.push(context.scriptsSource.label);
  }
  if (affected.length === 0) return "";

  return formatWarning(
    `Commands from ${affected.join(" and ")} aren't trusted yet.`,
    "They'll ask for approval before running — run 'samecmd trust' to approve them up front.",
  );
}

function sourceLabel(
  cmd: Pick<ProjectContext["commands"][number], "source" | "origin" | "overridden">,
  configSource: EvaluatedTrustSource | null,
  scriptsSource: EvaluatedTrustSource | null,
): string {
  if (cmd.source === "common") {
    return cmd.overridden ? out.dim("[common, overridden]") : out.dim("[common]");
  }
  return cmd.origin === "config"
    ? out.yellow(`[${configSource?.label ?? "samecmd.yml"}]`)
    : out.yellow(`[${scriptsSource?.label ?? "package.json"}]`);
}

/** Render the command table to a string for stdout (via `output`). */
export function renderCommandTable(
  commands: ProjectContext["commands"],
  configSource: EvaluatedTrustSource | null,
  scriptsSource: EvaluatedTrustSource | null = null,
): string {
  const maxNameLen = Math.max(...commands.map((c) => c.name.length));

  const truncate = (cmd: string) =>
    cmd.length <= MAX_CMD_DISPLAY_LENGTH ? cmd : cmd.slice(0, MAX_CMD_DISPLAY_LENGTH - 3) + "...";

  const truncated = commands.map((c) => truncate(c.cmd));
  const maxCmdLen = Math.max(...truncated.map((c) => c.length));

  const renderRow = (cmd: (typeof commands)[number], truncatedCmd: string) =>
    `  ${out.green(cmd.name.padEnd(maxNameLen))}  ${out.dim(truncatedCmd.padEnd(maxCmdLen))}  ${sourceLabel(cmd, configSource, scriptsSource)}`;

  const lines: string[] = [];
  let printedCustomHeader = false;
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i]!;
    if (cmd.source === "custom" && !printedCustomHeader) {
      lines.push("");
      lines.push(out.cyan("Custom commands:"));
      printedCustomHeader = true;
    }
    lines.push(renderRow(cmd, truncated[i]!));
  }

  const trustWarning = formatTrustWarning({ configSource, scriptsSource });
  if (trustWarning) {
    lines.push("");
    lines.push(trustWarning);
  }
  return lines.join("\n");
}

/** Render the `why` explanation to a string for stdout (via `output`). */
export function renderWhyOutput(common: DetectionResult, context: ProjectContext): string {
  const lines: string[] = [];
  lines.push(formatHeader("Project root:", common.projectRoot!));
  lines.push("");

  if (common.allIndicators.length === 0) {
    lines.push(out.dim("No stack indicators found."));
    return lines.join("\n");
  }

  lines.push(out.cyan("Indicators found (in priority order):"));
  const sorted = sortByPriority(common.allIndicators);
  for (const { indicator, stack } of sorted) {
    const stackDef = STACK_DEFINITIONS[stack];
    const selected = stack === common.detectedStack ? out.green(" ← selected") : "";
    lines.push(`  ${out.dim(`[${stackDef.priority}]`)} ${indicator} → ${stackDef.name}${selected}`);
  }

  lines.push("");
  lines.push(formatHeader("Selected stack:", context.stackName ?? "none"));

  const commonCommands = context.commands.filter((c) => c.source === "common");
  const customCommands = context.commands.filter((c) => c.source === "custom");

  if (commonCommands.length > 0) {
    lines.push("");
    lines.push(out.cyan("Resolved commands:"));
    for (const cmd of commonCommands) {
      const label = cmd.overridden ? out.dim("common, overridden") : out.dim("common");
      lines.push(
        `  ${out.green(cmd.name)} → ${out.dim(cmd.cmd)} ${out.dim("(")}${label}${out.dim(")")}`,
      );
    }
  }

  if (customCommands.length > 0) {
    lines.push("");
    lines.push(out.cyan("Custom commands:"));
    for (const cmd of customCommands) {
      const label =
        cmd.origin === "config"
          ? out.yellow(context.configSource?.label ?? "samecmd.yml")
          : out.yellow(context.scriptsSource?.label ?? "package.json");
      lines.push(
        `  ${out.green(cmd.name)} → ${out.dim(cmd.body ?? cmd.cmd)} ${out.dim("(")}${label}${out.dim(")")}`,
      );
    }
  }

  if (context.warnings.length > 0) {
    lines.push("");
    lines.push(out.yellow("Warnings:"));
    for (const warning of context.warnings) {
      lines.push(warning);
    }
  }
  const trustWarning = formatTrustWarning(context);
  if (trustWarning) {
    lines.push("");
    lines.push(trustWarning);
  }
  return lines.join("\n");
}
