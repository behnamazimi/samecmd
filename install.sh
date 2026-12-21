#!/usr/bin/env bash
# samecmd installer — downloads the prebuilt binary for your OS/arch from
# a GitHub release and checks it against that release's SHA256SUMS.
#
#   curl -fsSL https://github.com/behnamazimi/samecmd/releases/latest/download/install.sh | bash
#
# Works on macOS, Linux, and Windows (via WSL or Git Bash/MSYS2).
# Native Windows shells (cmd.exe / PowerShell) can't run this directly —
# run it from WSL or Git Bash instead.
#
# Env vars:
#   SAMECMD_INSTALL_DIR   Where to put the binary (default: $HOME/.local/bin)
#   SAMECMD_VERSION       Release to install, e.g. "0.1.1" (default: latest)

set -euo pipefail

REPO="behnamazimi/samecmd"
VERSION="${SAMECMD_VERSION:-latest}"
INSTALL_DIR="${SAMECMD_INSTALL_DIR:-$HOME/.local/bin}"

if [ -t 1 ]; then
	GREEN='\033[32m'
	YELLOW='\033[33m'
	RED='\033[31m'
	DIM='\033[2m'
	RESET='\033[0m'
else
	GREEN=''
	YELLOW=''
	RED=''
	DIM=''
	RESET=''
fi

info() { printf '%b\n' "$1"; }
die() {
	printf "${RED}error:${RESET} %s\n" "$1" >&2
	exit 1
}
need_cmd() { command -v "$1" >/dev/null 2>&1; }

detect_os() {
	case "$(uname -s)" in
	Linux*) echo "linux" ;;
	Darwin*) echo "darwin" ;;
	MINGW* | MSYS* | CYGWIN*) echo "windows" ;;
	*) echo "unknown" ;;
	esac
}

detect_arch() {
	case "$(uname -m)" in
	x86_64 | amd64) echo "x64" ;;
	arm64 | aarch64) echo "arm64" ;;
	*) echo "unknown" ;;
	esac
}

OS="$(detect_os)"
ARCH="$(detect_arch)"

[ "$OS" = "unknown" ] && die "unsupported OS: $(uname -s). If you're on Windows, run this from WSL or Git Bash."
[ "$ARCH" = "unknown" ] && die "unsupported architecture: $(uname -m). samecmd ships x64 and arm64 binaries only."

need_cmd curl || die "curl is required but wasn't found."

PLATFORM="${OS}-${ARCH}"
ASSET="samecmd-${PLATFORM}"
BINARY_NAME="samecmd"
if [ "$OS" = "windows" ]; then
	ASSET="${ASSET}.exe"
	BINARY_NAME="samecmd.exe"
fi

if [ "$VERSION" = "latest" ]; then
	BASE_URL="https://github.com/${REPO}/releases/latest/download"
	VERSION_LABEL="latest"
else
	BASE_URL="https://github.com/${REPO}/releases/download/v${VERSION}"
	VERSION_LABEL="v${VERSION}"
fi
DOWNLOAD_URL="${BASE_URL}/${ASSET}"

sha256_of() {
	if need_cmd sha256sum; then
		sha256sum "$1" | awk '{print $1}'
	elif need_cmd shasum; then
		shasum -a 256 "$1" | awk '{print $1}'
	else
		die "sha256sum or shasum is required to verify the download."
	fi
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

info "Downloading samecmd (${VERSION_LABEL}, ${PLATFORM})..."
curl -fsSL "$DOWNLOAD_URL" -o "$TMP_DIR/${ASSET}" \
	|| die "failed to download ${ASSET} from ${DOWNLOAD_URL}. Check that a release exists for ${VERSION_LABEL} on ${PLATFORM}."
curl -fsSL "${BASE_URL}/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS" \
	|| die "release ${VERSION_LABEL} has no SHA256SUMS, so the download can't be verified. Releases from before checksums were added don't have one."

# A sha256sum line is "<hash>  <name>", or "<hash> *<name>" in binary mode.
EXPECTED="$(awk -v f="$ASSET" '{ name = $2; sub(/^\*/, "", name) } name == f { print $1 }' "$TMP_DIR/SHA256SUMS")"
[ -n "$EXPECTED" ] || die "SHA256SUMS for ${VERSION_LABEL} doesn't list ${ASSET}."
ACTUAL="$(sha256_of "$TMP_DIR/${ASSET}")"
[ "$ACTUAL" = "$EXPECTED" ] || die "checksum mismatch for ${ASSET} (expected ${EXPECTED}, got ${ACTUAL}). Nothing was installed."
info "${DIM}Checksum verified.${RESET}"

mkdir -p "$INSTALL_DIR"
cp "$TMP_DIR/${ASSET}" "$INSTALL_DIR/${BINARY_NAME}"
chmod +x "$INSTALL_DIR/${BINARY_NAME}"

info "${GREEN}✓ Installed samecmd to ${INSTALL_DIR}/${BINARY_NAME}${RESET}"
info ""
# Same files and marker `samecmd setup` / `samecmd teardown` use (src/shell/setup.ts).
HOOK_FILE=""
for rc in .zshrc .bashrc .bash_profile .bash_login .profile .config/fish/config.fish; do
	if [ -f "$HOME/$rc" ] && grep -q "samecmd init" "$HOME/$rc" 2>/dev/null; then
		# shellcheck disable=SC2088 # shown to the user, never opened
		HOOK_FILE="~/$rc"
		break
	fi
done

NEEDS_PATH=true
case ":${PATH}:" in
*":${INSTALL_DIR}:"*) NEEDS_PATH=false ;;
esac

if [ -n "$HOOK_FILE" ] && [ "$NEEDS_PATH" = false ]; then
	info "Shell hook already set up in ${HOOK_FILE}. Open a new terminal to use this version."
	exit 0
fi

info "${YELLOW}Next steps:${RESET}"
if [ "$NEEDS_PATH" = true ]; then
	info "  • Add ${INSTALL_DIR} to your PATH:"
	info "    ${DIM}export PATH=\"${INSTALL_DIR}:\$PATH\"${RESET}"
fi
if [ -n "$HOOK_FILE" ]; then
	info "  • Shell hook already set up in ${HOOK_FILE}, so skip samecmd setup."
else
	info "  • Run: ${GREEN}samecmd setup${RESET}"
	info "  • Then open a new terminal, cd into a project, and run: ${GREEN}samecmd list${RESET}"
fi
