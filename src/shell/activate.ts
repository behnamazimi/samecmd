import { loadProjectContext } from "../project/resolve";
import { isDirectoryIgnored } from "../config/system";
import { err, log, trustReason } from "../cli-ui";
import { FISH_BUILTINS, FISH_KEYWORDS, SHELL_BUILTINS } from "../constants";
import type { ShellType } from "./init";

// Bare `for cmd in $_SAMECMD_ACTIVE` only word-splits in bash — zsh doesn't split
// unquoted parameter expansions by default (SH_WORD_SPLIT is off), so the whole
// space-joined list would become one bogus argument and every previous function
// leaks. Command substitution DOES word-split unquoted in both shells, so route
// the expansion through `printf` to get identical splitting behavior everywhere.
const UNREGISTER_PREVIOUS_COMMANDS =
  'for cmd in $(printf \'%s\' "$_SAMECMD_ACTIVE"); do unfunction "$cmd" 2>/dev/null || unset -f "$cmd" 2>/dev/null; done';

export async function generateActivateScript(
  startup = false,
  shell: ShellType = "zsh",
): Promise<string> {
  // includeDistrusted: register shell functions for every command (including
  // samecmd.yml ones) so typing any of them reaches `samecmd run`, which gates
  // execution behind a trust prompt when the file isn't trusted.
  const { context, systemConfig } = await loadProjectContext();

  const ignored = isDirectoryIgnored(process.cwd(), systemConfig, context.projectRoot);

  // Nudge the user about a not-yet-trusted/changed samecmd.yml whenever samecmd is
  // live here (a distrusted one was already reviewed, so no nudge). Goes to stderr
  // (via log) so it reaches the terminal without being eval'd as shell code — the
  // generated script is the stdout payload.
  if (
    systemConfig.enabled !== false &&
    !ignored &&
    context.projectRoot &&
    context.configSource &&
    context.configSource.trust !== "trusted" &&
    context.configSource.trust !== "blocked"
  ) {
    log.line(
      err.dim(
        `[samecmd] samecmd.yml ${trustReason(context.configSource.trust)} — commands will ask before running. Run: samecmd trust`,
      ),
    );
  }

  if (
    systemConfig.enabled === false ||
    ignored ||
    !context.projectRoot ||
    context.commands.length === 0
  ) {
    return shell === "fish" ? FISH_UNREGISTER : generateDeactivateScript();
  }

  const listOnEnter = systemConfig.list_on_enter === true && !startup;
  if (shell === "fish") {
    return fishActivateScript(
      context.commands.map((c) => c.name),
      listOnEnter,
    );
  }

  const lines: string[] = [];

  lines.push(UNREGISTER_PREVIOUS_COMMANDS);

  const commandNames = context.commands.map((c) => c.name).join(" ");
  lines.push(`_SAMECMD_ACTIVE="${commandNames}"`);

  for (const command of context.commands) {
    lines.push(functionDefinition(command.name));
  }

  if (listOnEnter) {
    lines.push("samecmd list");
    lines.push(
      `echo "\\033[2m  run 'samecmd config list_on_enter false' to turn this output off\\033[0m"`,
    );
  }

  return lines.join("\n");
}

/**
 * `command samecmd` so a function can never resolve back to itself. A name that is
 * also a shell builtin (`test`) only runs samecmd when typed at the prompt — called
 * from a function, rc file, or sourced script it falls through to the real builtin
 * (zsh: ZSH_EVAL_CONTEXT is exactly `toplevel:shfunc`; bash: FUNCNAME has one entry).
 */
export function functionDefinition(name: string): string {
  const run = `command samecmd run ${name} -- "$@"`;
  if (!SHELL_BUILTINS.has(name)) return `function ${name}() { ${run}; }`;
  const typedAtPrompt =
    'if [ -n "${ZSH_VERSION-}" ]; then [[ $ZSH_EVAL_CONTEXT == toplevel:shfunc ]]; else [[ ${#FUNCNAME[@]} -eq 1 ]]; fi';
  const fallThrough = `if [ -n "\${ZSH_VERSION-}" ] && (( \${+builtins[${name}]} )); then builtin ${name} "$@"; else command ${name} "$@"; fi; return`;
  return `function ${name}() { ${typedAtPrompt} || { ${fallThrough}; }; ${run}; }`;
}

const FISH_UNREGISTER = `for cmd in $_SAMECMD_ACTIVE
    functions -e -- $cmd
end
for cmd in $_SAMECMD_ABBRS
    abbr -e -- $cmd
end
set -g _SAMECMD_ACTIVE
set -g _SAMECMD_ABBRS`;

/**
 * Commands become functions, except names a fish function can't safely have: builtins, and
 * names with a `/`. Those become abbreviations, which expand to `samecmd run` only when
 * typed at the prompt (`_samecmd_expand` in init.ts decides).
 */
export function fishActivateScript(names: string[], listOnEnter = false): string {
  const usable = names.filter((n) => !FISH_KEYWORDS.has(n));
  const isAbbr = (n: string) => FISH_BUILTINS.has(n) || n.includes("/");
  const abbrs = usable.filter(isAbbr);
  const functions = usable.filter((n) => !isAbbr(n));

  const lines = [
    FISH_UNREGISTER,
    `set -g _SAMECMD_ACTIVE ${functions.join(" ")}`,
    `set -g _SAMECMD_ABBRS ${abbrs.join(" ")}`,
    ...functions.map((n) => `function ${n}; command samecmd run ${n} -- $argv; end`),
    // `--function` needs fish 3.6; older versions get the plain expansion.
    ...abbrs.map(
      (n) =>
        `abbr -a -g --function _samecmd_expand -- ${n} 2>/dev/null; or abbr -a -g -- ${n} 'samecmd run ${n} --'`,
    ),
  ];
  if (listOnEnter) {
    lines.push(
      "command samecmd list",
      `printf "\\033[2m  run 'samecmd config list_on_enter false' to turn this output off\\033[0m\\n"`,
    );
  }
  return lines.join("\n");
}

function generateDeactivateScript(): string {
  const lines: string[] = [];
  lines.push(UNREGISTER_PREVIOUS_COMMANDS);
  lines.push(`_SAMECMD_ACTIVE=""`);
  return lines.join("\n");
}
