.PHONY: dev build test lint fmt typecheck clean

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
