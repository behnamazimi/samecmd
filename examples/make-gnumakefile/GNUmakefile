# GNU make reads GNUmakefile before makefile and Makefile, so samecmd does too.
VERSION ::= 1.0.0

.PHONY: build test lint fmt

# One line declaring several targets: both `build` and `test` are registered.
build test:
	@echo "Building and testing $(VERSION) with GNUmakefile..."

# A double-colon rule is still a target.
lint::
	@echo "Linting with GNUmakefile..."

fmt:
	@echo "Formatting with GNUmakefile..."
