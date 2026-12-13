.PHONY: dev build test lint fmt typecheck clean

# uv has no generic dev command, so samecmd ships no `dev` default for uv:
# projects define it here (or in samecmd.yml).

dev:
	uv run python -m app

build:
	uv build

test:
	uv run pytest

lint:
	uv run ruff check .

fmt:
	uv run ruff format .

typecheck:
	uv run mypy .

clean:
	rm -rf dist build .venv
