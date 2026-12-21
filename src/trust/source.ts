import { distrustConfig, getTrustState, trustConfig, type TrustState } from "../config/trust";
import { ConfigFileError } from "../config/system";
import { DANGEROUS_BUILTINS, RESERVED_NAME_PREFIX } from "../constants";
import { formatWarning, err, log } from "../cli-ui";

export interface TrustSourceEntry {
  name: string;
  cmd: string;
  /** Raw script/target body, shown in script-origin prompts instead of the built `cmd`. */
  body?: string;
}

export interface TrustSourceSpec {
  origin: "config" | "script";
  /** Display label — "samecmd.yml", "package.json", "makefile", "justfile", or "Taskfile". */
  label: string;
  path: string;
  content: string;
  namePattern: RegExp;
  /** Candidate entries, already normalized by the caller (YAML/script parsing stays origin-specific). */
  entries: TrustSourceEntry[];
}

export interface EvaluatedTrustSource extends Omit<TrustSourceSpec, "entries" | "namePattern"> {
  trust: TrustState;
  /** Entries that passed the builtin/name checks. */
  accepted: TrustSourceEntry[];
  /** Entries rejected by the builtin/name checks, with a ready-to-display warning. */
  skipped: Array<{ name: string; warning: string }>;
}

/** Both of a project's trust sources (config, scripts), with the nulls filtered out. */
export function activeTrustSources(context: {
  configSource: EvaluatedTrustSource | null;
  scriptsSource: EvaluatedTrustSource | null;
}): EvaluatedTrustSource[] {
  return [context.configSource, context.scriptsSource].filter(
    (s): s is EvaluatedTrustSource => s !== null,
  );
}

function builtinWarning(origin: TrustSourceSpec["origin"], name: string): string {
  return origin === "config"
    ? formatWarning(
        `'${name}' in samecmd.yml shadows a shell builtin and was skipped.`,
        `Rename it to something like '${name}-project' instead.`,
      )
    : formatWarning(
        `script '${name}' shadows a shell builtin and was skipped.`,
        "It will never be listed or runnable as a bare command.",
      );
}

function invalidNameWarning(origin: TrustSourceSpec["origin"], name: string): string {
  return origin === "config"
    ? formatWarning(
        `command name '${name}' contains invalid characters and was skipped.`,
        "Use only letters, numbers, hyphens, and underscores.",
      )
    : formatWarning(
        `script '${name}' contains unsupported characters and was skipped.`,
        "Use only letters, numbers, hyphens, underscores, ':' or '/'.",
      );
}

/**
 * Computes trust state and partitions candidate entries into accepted/skipped
 * (dangerous builtin, invalid name) — the gating logic shared by the
 * samecmd.yml and project-script trust sources.
 */
export async function evaluateTrustSource(spec: TrustSourceSpec): Promise<EvaluatedTrustSource> {
  const trust = await getTrustState(spec.path, spec.content);
  const accepted: TrustSourceEntry[] = [];
  const skipped: Array<{ name: string; warning: string }> = [];

  for (const entry of spec.entries) {
    if (
      DANGEROUS_BUILTINS.has(entry.name) ||
      entry.name.toLowerCase().startsWith(RESERVED_NAME_PREFIX)
    ) {
      skipped.push({ name: entry.name, warning: builtinWarning(spec.origin, entry.name) });
      continue;
    }
    if (!spec.namePattern.test(entry.name)) {
      skipped.push({ name: entry.name, warning: invalidNameWarning(spec.origin, entry.name) });
      continue;
    }
    accepted.push(entry);
  }

  return {
    origin: spec.origin,
    label: spec.label,
    path: spec.path,
    content: spec.content,
    trust,
    accepted,
    skipped,
  };
}

function subjectPhrase(origin: TrustSourceSpec["origin"]): string {
  return origin === "config" ? "this project" : "this project's custom scripts";
}

function trustStateReason(trust: TrustState): string {
  switch (trust) {
    case "changed":
      return "changed since you trusted it";
    case "blocked":
      return "was set to never run";
    default:
      return "is not trusted yet";
  }
}

/**
 * Prompts for approval (unless already trusted) before a command from this
 * source runs: yes trusts and runs, no cancels this once, never records a
 * `blocked` decision. Returns true if execution may proceed. A `blocked` source
 * is refused without prompting until the user runs `samecmd trust`.
 */
export async function promptTrustAndPersist(
  source: EvaluatedTrustSource,
  opts: { commandName: string; commandLine: string },
): Promise<boolean> {
  if (source.trust === "trusted") return true;

  if (source.trust === "blocked") {
    log.error(
      `'${opts.commandName}' comes from ${source.label}, which you chose never to run.`,
      "Run 'samecmd trust' to allow it.",
    );
    return false;
  }

  const subject = subjectPhrase(source.origin);

  log.line();
  log.line(
    err.yellow(
      `This project's ${source.origin === "config" ? "samecmd.yml" : "custom scripts"} ${trustStateReason(source.trust)}.`,
    ),
  );
  log.line();
  log.line(`  ${err.cyan(opts.commandName)}  →  ${opts.commandLine}`);

  const alsoEnables = source.accepted.filter((e) => e.name !== opts.commandName);
  if (alsoEnables.length > 0) {
    const list =
      source.origin === "config"
        ? alsoEnables.map((e) => e.name).join(", ")
        : alsoEnables.map((e) => `${e.name} (${e.body ?? e.cmd})`).join(", ");
    log.line(err.dim(`  trusting also enables: ${list}`));
  }
  log.line(err.dim(`  ${source.path}`));
  log.line();

  const answer = (
    prompt(`Trust ${subject} and run '${opts.commandName}'? [y]es / [n]o / ne[v]er`) ?? ""
  )
    .trim()
    .toLowerCase();
  const never = answer === "v" || answer === "never";
  if (answer !== "y" && answer !== "yes" && !never) {
    log.note("Cancelled. Run 'samecmd trust' when ready.");
    return false;
  }

  try {
    if (never) await distrustConfig(source.path);
    else await trustConfig(source.path, source.content);
  } catch (e) {
    if (!(e instanceof ConfigFileError)) throw e;
    log.error(e.message);
    return false;
  }
  if (never) {
    log.note(`Won't ask again. Run 'samecmd trust' to allow ${subject}.`);
    return false;
  }
  log.line(err.green(`✓ Trusted ${subject}.`));
  return true;
}
