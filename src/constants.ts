export const MAX_WALK_UP_LEVELS = 20;
export const MAX_CMD_DISPLAY_LENGTH = 40;

export const CONFIG_FILENAMES = ["samecmd.yml", ".samecmd.yml", "samecmd.yaml", ".samecmd.yaml"];

/**
 * Every bash (3.2 and 5.x) and zsh builtin and reserved word. A registered
 * function with one of these names would take precedence over the builtin, so
 * activate.ts wraps such functions in a guard that only runs samecmd when typed
 * at the prompt — shell code (rc files, prompt themes, plugins) still gets the
 * real builtin. Regenerate with:
 *   bash -c 'compgen -b; compgen -k'; zsh -fc 'print -l ${(k)builtins} ${(k)reswords}'
 */
export const SHELL_BUILTINS = new Set(
  (
    "alias autoload bg bind bindkey break builtin bye caller case cd chdir command compadd " +
    "comparguments compcall compctl compdescribe compfiles compgen compgroups complete compopt " +
    "compquote compset comptags comptry compvalues continue coproc declare dirs disable disown do " +
    "done echo echotc echoti elif else emulate enable end esac eval exec exit export false fc fg fi " +
    "float for foreach function functions getln getopts hash help history if in integer jobs kill " +
    "let limit local log logout mapfile nocorrect noglob popd print printf private pushd pushln pwd " +
    "r read readarray readonly rehash repeat return sched select set setopt shift shopt source " +
    "suspend test then time times trap true ttyctl type typeset ulimit umask unalias unfunction " +
    "unhash unlimit unset unsetopt until vared wait whence where which while zcompile zformat zle " +
    "zmodload zparseopts zregexparse zstyle"
  ).split(" "),
);

/**
 * Fish builtins a command may share a name with. Fish refuses to define some of them as
 * functions (`test`), and has no way to tell a typed call from a scripted one for the
 * rest, so activate.ts uses an abbreviation, which only expands when typed.
 * Regenerate with: fish -c 'builtin -n'
 */
export const FISH_BUILTINS = new Set(
  (
    "abbr argparse bg bind block breakpoint cd commandline complete contains count disown " +
    "emit fg fish_indent fish_key_reader functions history jobs math path pwd random realpath " +
    "status string test type ulimit wait"
  ).split(" "),
);

/** Fish keywords: neither a function nor an abbreviation can stand in for these. */
export const FISH_KEYWORDS = new Set(["and", "begin", "break", "continue", "not", "or", "switch"]);

/** Shell syntax: a function with one of these names can't be called normally. */
const RESERVED_WORDS = [
  "case",
  "coproc",
  "do",
  "done",
  "elif",
  "else",
  "end",
  "esac",
  "fi",
  "for",
  "foreach",
  "function",
  "if",
  "in",
  "nocorrect",
  "noglob",
  "repeat",
  "select",
  "then",
  "time",
  "until",
  "while",
];

/**
 * Names never registered as commands, guard or not: shadowing them breaks the
 * shell itself, or samecmd's own hook, generated functions, and guard (which
 * call `command`, `builtin`, `printf`, `unfunction`, `unset`, `return`, …).
 */
export const DANGEROUS_BUILTINS = new Set([
  // Filesystem / process commands that would be catastrophic to shadow.
  "cd",
  "ls",
  "rm",
  "mkdir",
  "rmdir",
  "mv",
  "cp",
  "echo",
  "kill",
  "exit",
  // Shell-environment builtins — overriding breaks the shell session itself.
  "export",
  "source",
  "eval",
  "exec",
  "alias",
  "unalias",
  "unset",
  "trap",
  "set",
  "shift",
  "read",
  "local",
  "typeset",
  "declare",
  "true",
  "false",
  "setopt",
  "shopt",
  "emulate",
  // Used by samecmd's init script, generated functions, and builtin guard.
  "command",
  "builtin",
  "printf",
  "unfunction",
  "return",
  "autoload",
  "zmodload",
  "sched",
  ...RESERVED_WORDS,
  // samecmd itself: a `samecmd` function would make every generated function recurse.
  "samecmd",
  "same",
]);

/** Prefix of samecmd's own shell functions and variables (`_samecmd_hook`, `_SAMECMD_ACTIVE`). */
export const RESERVED_NAME_PREFIX = "_samecmd";

export function getVersion(): string {
  const packageJson = require("../package.json");
  return packageJson.version;
}
