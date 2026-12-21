#!/usr/bin/env bash
# Cross-compiles the samecmd binary for every supported OS/arch combination
# using Bun's --compile --target flag. Output goes to bin/samecmd-<platform>[.exe].
#
#   bun run build:all
#   make build-all

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

PLATFORMS=(
	darwin-arm64
	darwin-x64
	linux-x64
	linux-arm64
	windows-x64
	windows-arm64
)

mkdir -p bin

for platform in "${PLATFORMS[@]}"; do
	outfile="bin/samecmd-${platform}"
	case "$platform" in
	windows-*) outfile="${outfile}.exe" ;;
	esac

	printf 'Building %s...\n' "$platform"
	# Without the autoload flags, the binary runs `preload` scripts from the bunfig.toml of
	# whatever folder you cd into, and passes that folder's .env to every command.
	bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
		--target="bun-${platform}" src/cli.ts --outfile "$outfile"
done

printf '\033[32m✓ Built binaries for all platforms in bin/\033[0m\n'
ls -1 bin/
