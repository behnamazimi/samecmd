.PHONY: build build-all install install-system uninstall dev-shell 

build:
	@mkdir -p bin
	@bun build --compile src/cli.ts --outfile bin/samecmd

build-all:
	@./scripts/build-all.sh

install: build
	@mkdir -p ~/.local/bin
	@cp bin/samecmd ~/.local/bin/samecmd
	@printf "\033[32m✓ Installed samecmd to ~/.local/bin/samecmd\033[0m\n"
	@printf "\n"
	@printf "[IMPORTANT] Next steps:\n"
	@if ! which samecmd > /dev/null 2>&1; then \
		printf "  • \033[33mAdd ~/.local/bin to your PATH\033[0m\n"; \
		printf "    \033[2mexport PATH=\"\$$HOME/.local/bin:\$$PATH\"\033[0m\n"; \
	fi
	@printf "  • \033[33mRun: \033[36msamecmd setup\033[0m\n"
	
install-system: build
	@cp bin/samecmd /usr/local/bin/samecmd
	@echo "✓ Installed samecmd to /usr/local/bin/samecmd"

uninstall:
	@which samecmd > /dev/null 2>&1 || bun run src/cli.ts teardown 2>/dev/null || true
	@./uninstall.sh
	@echo "  To uninstall system-wide: sudo rm /usr/local/bin/samecmd"

dev-shell:
	@echo "Starting zsh with samecmd loaded from source..."
	@zsh -c 'eval "$$(bun run src/cli.ts init zsh)"; exec zsh'
