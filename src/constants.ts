export const MAX_WALK_UP_LEVELS = 20;
export const MAX_CMD_DISPLAY_LENGTH = 40;

export const CONFIG_FILENAMES = ["samecmd.yml", ".samecmd.yml", "samecmd.yaml", ".samecmd.yaml"];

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
  // eval/exec are used by samecmd's own hook (`eval "$(samecmd activate)"`)
  // and by many tools in .zshrc/.bashrc (e.g. `eval "$(brew shellenv)"`).
  "eval",
  "exec",
  // alias/unalias — samecmd's init runs `alias same=samecmd`; overriding
  // these breaks shell aliasing.
  "alias",
  "unalias",
  // unset — samecmd's deregister loop uses `unset -f $cmd`; overriding this
  // would prevent old shell functions from being cleaned up on cd.
  "unset",
  // trap — used for signal handling in shell scripts; overriding breaks
  // ERR/EXIT handlers and samecmd's own SIGINT forwarding.
  "trap",
]);

export function getVersion(): string {
  const packageJson = require("../package.json");
  return packageJson.version;
}
