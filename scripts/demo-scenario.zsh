#!/usr/bin/env zsh
# Scripted terminal session for the asciinema demo (see scripts/record-demo.sh).
# Simulates a human typing each command, then really runs it through the
# samecmd binary in bin/ — every line of output on the recording is genuine.
REPO_ROOT="${0:A:h:h}"
export PATH="$REPO_ROOT/bin:$PATH"
export NODE_NO_WARNINGS=1
# Isolate config/trust state in a scratch dir so recording never reads or
# writes the real machine's ~/.config/samecmd.
export XDG_CONFIG_HOME="$(mktemp -d)"

cd "$REPO_ROOT/examples"
eval "$(samecmd init zsh)" >/dev/null 2>&1

# Pre-trust node-yarn's custom scripts out of sight, so the "expose_scripts"
# beat later in the demo doesn't stop on an interactive trust prompt.
(
  samecmd config set expose_scripts true >/dev/null 2>&1
  cd node-yarn
  samecmd trust --yes >/dev/null 2>&1
)

BOLD=$'\e[1m'
DIM=$'\e[2m'
CYAN=$'\e[36m'
GREEN=$'\e[32m'
YELLOW=$'\e[33m'
WHITE=$'\e[37m'
RESET=$'\e[0m'

# $1 = text to type, $2 = color to type it in (defaults to white).
typewrite() {
  local text="$1" color="${2:-$WHITE}" i char
  printf '%s' "$color"
  for (( i = 1; i <= ${#text}; i++ )); do
    char="${text[i]}"
    printf '%s' "$char"
    sleep 0.035
  done
  printf '%s' "$RESET"
}

prompt() {
  printf '%s%s%s %s❱%s ' "$BOLD$CYAN" "$(basename "$PWD")" "$RESET" "$GREEN" "$RESET"
}

# Erases whatever's on the current line and homes the cursor to column 0.
# Every beat (narrate/run) starts with this, so a leftover idle prompt from
# the previous beat never bleeds into — or gets doubled with — the next one.
fresh_line() {
  printf '\r\033[2K'
}

# Wipes the screen between sections; falls back to raw escapes if `clear`
# isn't happy about the terminal (e.g. no terminfo entry).
clear_screen() {
  clear 2>/dev/null || printf '\033[H\033[2J'
  sleep 0.3
}

# Renders one or more bold caption lines — no prompt, no dir prefix — so it
# reads as a header rather than a typed command. Pass multiple args for a
# multi-line header typed one line after another with no gap between them.
narrate() {
  fresh_line
  local line
  for line in "$@"; do
    typewrite "$line" "$BOLD$YELLOW"
    printf '\n'
  done
  printf '\n'
}

# Types a real command, then actually executes it so the output is genuine.
# Leaves the next (empty) prompt sitting on screen right after the output —
# "ready for the next command" — with the cursor resting naturally after it
# (not parked back at column 0, which would look broken on the final frame).
run() {
  fresh_line
  prompt
  typewrite "$1" "$WHITE"
  sleep 0.51
  printf '\n'
  eval "$1"
  prompt
}

clear_screen

narrate "# samecmd demo time! 🎉" "# Same commands. Any stack. Zero config."
sleep 1.5

run "cd node-npm"
sleep 0.51
run "test"
sleep 1.5

run "cd ../go-project"
sleep 0.51
run "test"
sleep 1.5

run "cd ../node-pnpm"
sleep 0.51
run "test"
sleep 1.5

clear_screen
narrate "# Use samecmd list to see registered commands" "# It can expose and run custom and non-canonical commands too"
sleep 1.5
run "cd ../node-yarn"
sleep 0.51
run "samecmd list"
sleep 1.5
run "build-prod"
sleep 1.5

clear_screen
narrate "# Enjoy! 👋"
sleep 1
