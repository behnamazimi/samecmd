#!/usr/bin/env bash
# samecmd uninstaller — removes the shell hook, the installed binary, and
# ~/.config/samecmd. Works whether samecmd was installed via install.sh,
# `make install`, or `make install-system` — no cloned repo required.
#
#   curl -fsSL https://raw.githubusercontent.com/behnamazimi/samecmd/main/uninstall.sh | bash
#
# Works on macOS, Linux, and Windows (via WSL or Git Bash/MSYS2).

set -eu

if [ -t 1 ]; then
	GREEN='\033[32m'
	YELLOW='\033[33m'
	RESET='\033[0m'
else
	GREEN=''
	YELLOW=''
	RESET=''
fi

info() { printf '%b\n' "$1"; }
need_cmd() { command -v "$1" >/dev/null 2>&1; }

# Remove the shell hook first, while samecmd can still run.
if need_cmd samecmd; then
	samecmd teardown 2>/dev/null || true
	info "${GREEN}✓ Removed shell hook${RESET}"
fi

REMOVED_ANY=false
remove_bin() {
	path="$1"
	[ -f "$path" ] || return 0
	if rm -f "$path" 2>/dev/null; then
		info "${GREEN}✓ Removed ${path}${RESET}"
		REMOVED_ANY=true
	else
		info "${YELLOW}Couldn't remove ${path} — try: sudo rm \"${path}\"${RESET}"
	fi
}

# Covers every place install.sh / make install / make install-system put it,
# plus wherever it currently resolves on PATH.
LOCATIONS="$HOME/.local/bin/samecmd $HOME/.local/bin/samecmd.exe /usr/local/bin/samecmd /usr/local/bin/samecmd.exe"
if need_cmd samecmd; then
	LOCATIONS="$(command -v samecmd) $LOCATIONS"
fi

for path in $LOCATIONS; do
	remove_bin "$path"
done

if [ "$REMOVED_ANY" = false ]; then
	info "${YELLOW}No installed samecmd binary found on PATH or in common install dirs.${RESET}"
fi

if [ -d "$HOME/.config/samecmd" ]; then
	rm -rf "$HOME/.config/samecmd"
	info "${GREEN}✓ Removed ~/.config/samecmd${RESET}"
fi

info ""
info "${GREEN}✓ samecmd uninstalled${RESET}"
info "  Open a new shell for the change to take effect."
