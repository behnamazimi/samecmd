import { loadProjectContext } from "../project/resolve";
import { isDirectoryIgnored } from "../config/system";
import { err, log, trustReason } from "../cli-ui";

// Bare `for cmd in $_SAMECMD_ACTIVE` only word-splits in bash — zsh doesn't split
// unquoted parameter expansions by default (SH_WORD_SPLIT is off), so the whole
// space-joined list would become one bogus argument and every previous function
// leaks. Command substitution DOES word-split unquoted in both shells, so route
// the expansion through `printf` to get identical splitting behavior everywhere.
const UNREGISTER_PREVIOUS_COMMANDS =
  'for cmd in $(printf \'%s\' "$_SAMECMD_ACTIVE"); do unfunction "$cmd" 2>/dev/null || unset -f "$cmd" 2>/dev/null; done';

export async function generateActivateScript(startup = false): Promise<string> {
  // includeDistrusted: register shell functions for every command (including
  // samecmd.yml ones) so typing any of them reaches `samecmd run`, which gates
  // execution behind a trust prompt when the file isn't trusted.
  const { context, systemConfig } = await loadProjectContext();

  const ignored = isDirectoryIgnored(process.cwd(), systemConfig);

  // Nudge the user about a not-yet-trusted/changed/distrusted samecmd.yml whenever
  // samecmd is live here. Goes to stderr (via log) so it reaches the terminal
  // without being eval'd as shell code — the generated script is the stdout payload.
  if (
    !systemConfig.disabled &&
    !ignored &&
    context.projectRoot &&
    context.configSource &&
    context.configSource.trust !== "trusted"
  ) {
    log.line(
      err.dim(
        `[samecmd] samecmd.yml ${trustReason(context.configSource.trust)} — commands will ask before running. Run: samecmd trust`,
      ),
    );
  }

  if (systemConfig.disabled || ignored || !context.projectRoot || context.commands.length === 0) {
    return generateDeactivateScript();
  }

  const lines: string[] = [];

  lines.push(UNREGISTER_PREVIOUS_COMMANDS);

  const commandNames = context.commands.map((c) => c.name).join(" ");
  lines.push(`_SAMECMD_ACTIVE="${commandNames}"`);

  for (const command of context.commands) {
    const functionDef = `function ${command.name}() { samecmd run ${command.name} -- "$@"; }`;
    lines.push(functionDef);
  }

  if (systemConfig.list_on_enter && !startup) {
    lines.push("samecmd list");
    lines.push(
      `echo "\\033[2m  run 'samecmd config set list_on_enter false' to turn this output off\\033[0m"`,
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
