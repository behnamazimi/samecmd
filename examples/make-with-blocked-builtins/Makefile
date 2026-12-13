.PHONY: dev build test deploy report help eval exec source samecmd printf command

dev:
	@echo "Running dev server..."

build:
	@echo "Building..."

test:
	@echo "Running tests..."

deploy:
	@echo "Deploying..."

report:
	@echo "Generating report..."

# `help` is a shell builtin but harmless to shadow: with expose_scripts it is
# registered behind a guard, so typing `help` runs this target while shell code
# calling `help` still gets the builtin.
help:
	@echo "Available targets: dev build test deploy report"

# These targets exist in the Makefile but are blocked by samecmd's
# DANGEROUS_BUILTINS list — they will never be registered as shell
# functions. Visible via `samecmd why` as skipped entries when
# expose_scripts is enabled.
eval:
	@echo "Running evals..."

exec:
	@echo "Exec into container..."

source:
	@echo "Sourcing environment..."

# Never registered: a `samecmd` function would make every generated function
# recurse into itself, and samecmd's own generated code calls `printf` and
# `command`.
samecmd:
	@echo "samecmd target..."

printf:
	@echo "printf target..."

command:
	@echo "command target..."
