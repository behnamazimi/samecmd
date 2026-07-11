.PHONY: dev build test deploy report eval exec source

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
