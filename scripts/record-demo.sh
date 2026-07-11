#!/usr/bin/env bash
# Records the scripted samecmd demo (scripts/demo-scenario.zsh) with asciinema.
#
#   ./scripts/record-demo.sh              # writes demo.cast at repo root
#   ./scripts/record-demo.sh out/name.cast # writes to a custom path
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

OUTFILE="${1:-demo.cast}"
mkdir -p "$(dirname "$OUTFILE")"

if ! command -v asciinema >/dev/null 2>&1; then
	echo "asciinema is required — install it with: brew install asciinema" >&2
	exit 1
fi

echo "Building samecmd..."
make build >/dev/null

rm -f "$OUTFILE"
asciinema rec \
	--title "samecmd — same commands, any stack" \
	--idle-time-limit 2 \
	--command "zsh scripts/demo-scenario.zsh" \
	"$OUTFILE"

echo "✓ Recorded $OUTFILE"
echo "  Preview: asciinema play $OUTFILE"

GIFFILE="${OUTFILE%.cast}.gif"
if command -v agg >/dev/null 2>&1; then
	echo "Rendering $GIFFILE..."
	agg --font-size 20 --rows 14 --cols 90 --idle-time-limit 2 "$OUTFILE" "$GIFFILE"
	echo "✓ Rendered $GIFFILE"
else
	echo "agg not found — skipping GIF render. Install with: brew install agg" >&2
fi
