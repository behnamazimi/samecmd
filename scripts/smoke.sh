#!/usr/bin/env bash
# Runs samecmd's commands with the real tools, on small throwaway projects.
#
#   scripts/smoke.sh                 every stack below, in parallel
#   scripts/smoke.sh uv deno         just these
#
# Needs bin/samecmd (`bun run build`). A stack whose tool isn't installed is skipped, or
# fails when SMOKE_REQUIRE_ALL=1 (CI), so a missing tool can't pass unnoticed.

# The smoke_* functions and their helpers are called by name from the runner.
# shellcheck disable=SC2329

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SAMECMD="${SAMECMD:-$ROOT/bin/samecmd}"
# Output is matched as plain text; CI runners may force color on.
export NO_COLOR=1
unset FORCE_COLOR
STACKS=(isolation just task uv poetry pdm hatch deno php laravel ruby rails dotnet go rust maven gradle fish)

# ─── Helpers ────────────────────────────────────────────────────────────────

# expect <command line samecmd should run> <text the output must have> <name> [args...]
expect() {
	local want_cmd="$1" want_out="$2" out status
	shift 2
	out="$("$SAMECMD" run "$1" -- "${@:2}" 2>&1 </dev/null)"
	status=$?
	if [ "$status" -eq 0 ] && [[ "$out" == *"→ $want_cmd"$'\n'* || "$out" == *"→ $want_cmd" ]] &&
		[[ "$out" == *"$want_out"* ]]; then
		echo "ok    $* → $want_cmd"
		return
	fi
	echo "FAIL  $* (exit $status): wanted '$want_cmd' with '$want_out' in its output. Got:"
	printf '%s\n' "$out" | tail -25
	exit 1
}

# listed <name> / not_listed <name>: whether samecmd offers the command here.
listed() { "$SAMECMD" list 2>/dev/null | grep -qE "^  $1 " || { echo "FAIL  $1 isn't listed" && exit 1; }; }
not_listed() { ! "$SAMECMD" list 2>/dev/null | grep -qE "^  $1 " || { echo "FAIL  $1 is listed" && exit 1; }; }

needs() {
	local tool
	for tool in "$@"; do
		command -v "$tool" >/dev/null 2>&1 && continue
		echo "$tool isn't installed"
		[ "${SMOKE_REQUIRE_ALL:-0}" = 1 ] && exit 1
		exit 77
	done
}

# uv runs these Python tools without installing them.
uvx_shim() {
	needs uv
	mkdir -p "$WORK/shims"
	printf '#!/bin/sh\nexec uvx -q %s "$@"\n' "$1" >"$WORK/shims/$1"
	chmod +x "$WORK/shims/$1"
	export PATH="$WORK/shims:$PATH"
}

python_test_file() { echo 'def test_a(): pass' >test_a.py; }

# ─── Stacks ─────────────────────────────────────────────────────────────────

# Bun-built binaries load bunfig.toml and .env from the current folder unless told not to.
# That would run a repo's code on `cd`, and leak its .env into every command.
smoke_isolation() {
	needs make
	echo 'preload = ["./preload.ts"]' >bunfig.toml
	echo 'await Bun.write("preload-ran", "");' >preload.ts
	echo 'LEAKED=yes' >.env
	# shellcheck disable=SC2016 # make expands it, not this script
	printf 'dev:\n\t@echo "leaked=[$$LEAKED]"\n' >Makefile
	"$SAMECMD" activate >/dev/null
	expect "make dev" "leaked=[]" dev
	[ ! -e preload-ran ] || { echo "FAIL  a project's bunfig.toml preload ran" && exit 1; }
}

smoke_just() {
	needs just npm
	cp -R "$ROOT/examples/just-project/." .
	expect "just build" "Building example:latest" build
	expect "just test --flag 'a b'" "Testing with just: --flag a b" test --flag "a b"
	expect "npm run dev" "Starting dev server" dev
}

smoke_task() {
	needs task
	cp -R "$ROOT/examples/task-project/." .
	expect "task build" "Building with Task" build
	expect "task test -- -v" "Testing with Task -v" test -v
	expect "task fmt" "Formatting with Task" fmt
	not_listed seed
}

smoke_uv() {
	needs uv
	cat >pyproject.toml <<-'TOML'
		[project]
		name = "smoke"
		version = "0.1.0"
		requires-python = ">=3.10"
		[dependency-groups]
		dev = ["pytest", "ruff", "mypy"]
	TOML
	printf 'def test_a() -> None:\n    assert True\n' >test_a.py
	uv lock -q
	expect "uv sync" "pytest" deps
	expect "uv run pytest -q" "1 passed" test -q
	expect "uv run ruff check ." "All checks passed" lint
	expect "uv run ruff format ." "unchanged" fmt
	expect "uv run mypy ." "no issues found" typecheck
}

smoke_poetry() {
	uvx_shim poetry
	export POETRY_VIRTUALENVS_IN_PROJECT=1
	cat >pyproject.toml <<-'TOML'
		[tool.poetry]
		package-mode = false
		[tool.poetry.dependencies]
		python = ">=3.10"
		[tool.poetry.group.dev.dependencies]
		pytest = "*"
	TOML
	python_test_file
	poetry lock -q
	expect "poetry install" "pytest" deps
	expect "poetry run pytest -q" "1 passed" test -q
	not_listed lint
}

smoke_pdm() {
	uvx_shim pdm
	export PDM_CHECK_UPDATE=0
	cat >pyproject.toml <<-'TOML'
		[project]
		name = "smoke"
		version = "0.1.0"
		requires-python = ">=3.10"
		[dependency-groups]
		dev = ["pytest"]
		[tool.pdm]
		distribution = false
		[tool.pdm.scripts]
		serve = "echo serving"
	TOML
	python_test_file
	pdm lock -q
	expect "pdm install" "" deps
	expect "pdm run pytest -q" "1 passed" test -q
	expect "pdm run serve now" "serving now" dev now
}

smoke_hatch() {
	uvx_shim hatch
	cat >pyproject.toml <<-'TOML'
		[build-system]
		requires = ["hatchling"]
		build-backend = "hatchling.build"
		[project]
		name = "smokepkg"
		version = "0.1.0"
		[tool.hatch.envs.default.scripts]
		dev = "echo hatch dev {args}"
	TOML
	mkdir smokepkg tests
	touch smokepkg/__init__.py tests/__init__.py
	(cd tests && python_test_file)
	expect "hatch run dev now" "hatch dev now" dev now
	expect "hatch test -q" "1 passed" test -q
	expect "hatch build" "smokepkg-0.1.0" build
}

smoke_deno() {
	needs deno
	cp -R "$ROOT/examples/deno-project/." .
	echo 'Deno.test("a", () => {});' >a_test.ts
	expect "deno install" "" deps
	expect "deno task test" "1 passed" test
	expect "deno fmt" "Checked" fmt
	expect "deno lint" "Checked" lint
	expect "deno check ." "" typecheck
}

smoke_php() {
	needs php composer
	cat >composer.json <<-'JSON'
		{
		  "name": "smoke/smoke",
		  "require-dev": { "phpunit/phpunit": "*", "laravel/pint": "*", "phpstan/phpstan": "*" },
		  "scripts": { "serve": "echo serving" }
		}
	JSON
	cat >ATest.php <<-'PHP'
		<?php

		final class ATest extends PHPUnit\Framework\TestCase
		{
		    public function test_a(): void
		    {
		        $this->assertSame(2, 1 + 1);
		    }
		}
	PHP
	echo '<phpunit><testsuites><testsuite name="a"><file>ATest.php</file></testsuite></testsuites></phpunit>' >phpunit.xml
	printf 'parameters:\n  level: 0\n  paths: [ATest.php]\n' >phpstan.neon
	expect "composer install" "autoload" deps
	expect "vendor/bin/phpunit" "1 test" test
	expect "vendor/bin/pint" "" fmt
	expect "vendor/bin/pint --test" "" lint
	expect "vendor/bin/phpstan analyse" "No errors" typecheck
	expect "composer run serve -- --port 3" "--port" dev --port 3
}

smoke_laravel() {
	needs php composer npm
	composer create-project -q --no-interaction laravel/laravel app
	cd app || exit 1
	listed dev
	expect "composer install" "" deps
	# Assets come from the package.json next to composer.json.
	npm install --silent --no-audit --no-fund || exit 1
	expect "npm run build" "built in" build
	expect "php artisan migrate --force" "" migrate --force
	expect "composer run test" "passed" test
}

smoke_ruby() {
	needs ruby bundle
	export BUNDLE_PATH="$WORK/bundle"
	printf 'source "https://rubygems.org"\ngem "rake"\ngem "minitest"\n' >Gemfile
	printf 'require "rake/testtask"\nRake::TestTask.new(:test) { |t| t.pattern = "test_*.rb" }\n' >Rakefile
	printf 'require "minitest/autorun"\nclass A < Minitest::Test; def test_a; assert true; end; end\n' >test_a.rb
	expect "bundle install" "Bundle complete" deps
	expect "bundle exec rake test" "0 failures" test
}

smoke_rails() {
	needs ruby bundle
	# Rails 8 needs Ruby 3.2; macOS ships 2.6.
	ruby -e 'exit(RUBY_VERSION >= "3.2")' || needs "ruby-3.2-or-newer"
	export GEM_HOME="$WORK/gems" PATH="$WORK/gems/bin:$PATH"
	gem install --silent --no-document rails || exit 1
	rails new app --minimal --no-skip-rubocop --quiet || exit 1
	cd app || exit 1
	expect "bundle install" "Bundle complete" deps
	expect "bundle exec rubocop" "no offenses" lint
	expect "bin/rails db:migrate" "" migrate
	expect "bin/rails test" "0 failures" test
}

smoke_dotnet() {
	needs dotnet
	export DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
	dotnet new console -n App -o . >/dev/null
	expect "dotnet run" "Hello, World!" dev
	expect "dotnet build" "0 Error(s)" build
	dotnet new sln -n "My App" >/dev/null
	local solution
	solution="$(ls -- *.sln*)"
	dotnet sln "$solution" add App.csproj >/dev/null
	expect "dotnet build '$solution'" "0 Error(s)" build
	expect "dotnet format '$solution' --verify-no-changes" "" lint
}

smoke_go() {
	needs go
	printf 'module smoke\n\ngo 1.21\n' >go.mod
	mkdir -p cmd/api
	printf 'package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n\nfunc main() { fmt.Println("api", os.Args[1:]) }\n' >cmd/api/main.go
	expect "go mod download" "" deps
	expect "go run ./cmd/api --port 1" "api [--port 1]" dev --port 1
	expect "go build ./..." "" build
}

smoke_rust() {
	needs cargo
	cargo init -q --lib --name smoke .
	not_listed dev
	expect "cargo fetch" "" deps
	expect "cargo test" "test result: ok" test
	mkdir src/bin
	echo 'fn main() { println!("hello from rust"); }' >src/bin/smoke.rs
	expect "cargo run" "hello from rust" dev
}

smoke_maven() {
	needs mvn
	cp "$ROOT/examples/maven-project/pom.xml" .
	not_listed lint
	expect "mvn dependency:resolve" "BUILD SUCCESS" deps
	expect "mvn package -DskipTests" "BUILD SUCCESS" build
}

smoke_gradle() {
	needs gradle
	printf 'plugins { id "java" }\n' >build.gradle
	touch settings.gradle
	expect "gradle assemble" "BUILD SUCCESSFUL" build
	expect "gradle test" "BUILD SUCCESSFUL" test
	not_listed e2e
}

# A real interactive session: abbreviations only expand at a prompt.
smoke_fish() {
	needs fish expect just
	mkdir bin
	ln -s "$SAMECMD" bin/samecmd
	PATH="$PWD/bin:$PATH" SHELL="$(command -v fish)" TERM=dumb \
		command expect "$ROOT/scripts/smoke-fish.exp" "$ROOT/examples"
}

# ─── Runner ─────────────────────────────────────────────────────────────────

[ -x "$SAMECMD" ] || {
	echo "error: $SAMECMD doesn't exist. Run: bun run build" >&2
	exit 1
}

TMP="$(mktemp -d)"
trap 'chmod -R u+w "$TMP" 2>/dev/null; rm -rf "$TMP"' EXIT
[ $# -gt 0 ] && STACKS=("$@")

pids=()
for stack in "${STACKS[@]}"; do
	(
		WORK="$TMP/$stack"
		# Outside the repo, and never reading or writing the developer's own config.
		export XDG_CONFIG_HOME="$WORK/config" XDG_DATA_HOME="$WORK/data"
		mkdir -p "$WORK/project"
		cd "$WORK/project" || exit 1
		"smoke_$stack"
	) >"$TMP/$stack.log" 2>&1 &
	pids+=($!)
done

failed=0
for i in "${!STACKS[@]}"; do
	stack="${STACKS[$i]}"
	wait "${pids[$i]}"
	case $? in
	0) echo "✓ $stack" ;;
	77) echo "- $stack skipped: $(tail -1 "$TMP/$stack.log")" ;;
	*)
		echo "✗ $stack"
		sed 's/^/    /' "$TMP/$stack.log"
		failed=1
		;;
	esac
done
exit $failed
