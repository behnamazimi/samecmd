export type ShellType = "zsh" | "bash";

// Re-activate after a command that changes settings or trust, so the change shows in
// this shell now instead of on the next cd. _SAMECMD_STARTUP keeps list_on_enter quiet.
const RELOAD_WRAPPER = `function samecmd() {
  command samecmd "$@"
  local _samecmd_status=$?
  case "$1" in
    config) [ $# -ge 3 ] && eval "$(_SAMECMD_STARTUP=1 command samecmd activate)" ;;
    ignore) { [ "$2" = add ] || [ "$2" = remove ]; } && eval "$(_SAMECMD_STARTUP=1 command samecmd activate)" ;;
    trust) eval "$(_SAMECMD_STARTUP=1 command samecmd activate)" ;;
  esac
  return $_samecmd_status
}`;

export function generateInitScript(shell: ShellType): string {
  switch (shell) {
    case "zsh":
      return generateZshInit();
    case "bash":
      return generateBashInit();
    default:
      throw new Error(`Unsupported shell: ${shell}; supported shells: zsh, bash`);
  }
}

function generateZshInit(): string {
  return `# samecmd initialization for zsh
autoload -U add-zsh-hook
add-zsh-hook chpwd _samecmd_hook

function _samecmd_hook() {
  eval "$(samecmd activate)"
}

${RELOAD_WRAPPER}

alias same=samecmd

# Activate immediately so functions exist before the first prompt; this
# suppresses list_on_enter output.
eval "$(_SAMECMD_STARTUP=1 samecmd activate)"

# chpwd never fires for the directory a shell starts in, so list_on_enter
# would otherwise never show when opening a new terminal inside a project.
# A plain precmd hook still isn't safe for this: powerlevel10k's instant
# prompt keeps stdout/stderr redirected into a hidden capture file, and it
# forces its own precmd (which tears that redirect down) to always run last
# — so any precmd hook we add still executes, and prints, before that
# teardown, getting flagged as "console output during zsh initialization".
# zsh/sched's queue is a separate, later phase (checked right before the
# next prompt, or while idling at the prompt), so scheduling a second or so
# out reliably lands after that cycle's precmd batch — p10k's teardown
# included — instead of racing it via hook order.
function _samecmd_startup_list() {
  eval "$(samecmd activate)"
}
zmodload zsh/sched 2>/dev/null && sched -o +1 _samecmd_startup_list
`;
}

function generateBashInit(): string {
  return `# samecmd initialization for bash
function _samecmd_hook() {
  if [[ "$PWD" == "$_SAMECMD_LAST_DIR" ]]; then return; fi
  _SAMECMD_LAST_DIR="$PWD"
  eval "$(samecmd activate)"
}

# Trigger on every prompt (bash doesn't have a native chpwd hook)
PROMPT_COMMAND="_samecmd_hook\${PROMPT_COMMAND:+; $PROMPT_COMMAND}"

${RELOAD_WRAPPER}

alias same=samecmd

# Activate immediately so functions exist before the first prompt. This
# suppresses list_on_enter, but PROMPT_COMMAND naturally re-fires _samecmd_hook
# (without _SAMECMD_STARTUP) right as the first prompt renders — after prompt
# frameworks finish mounting — so the list still shows there, deferred by one
# render cycle, mirroring the precmd-based deferral used for zsh.
eval "$(_SAMECMD_STARTUP=1 samecmd activate)"
`;
}
