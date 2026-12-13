# A variable assignment, not a target: `docs` must not be registered.
docs:=./docs

.PHONY: dev build test

dev:
	@echo "Running dev with make..."

build:
	@echo "Building with make..."

# `test` is also a shell builtin: activate registers it behind a guard, so typing
# `test` runs this target while shell code calling `test -n …` gets the builtin.
test:
	@echo "Testing with make..."
