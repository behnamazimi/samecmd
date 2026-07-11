.PHONY: dev build test lint fmt typecheck clean

dev:
	poetry run python -m app

build:
	poetry build

test:
	poetry run pytest

lint:
	poetry run ruff check .

fmt:
	poetry run ruff format .

typecheck:
	poetry run mypy .

clean:
	rm -rf dist build .venv
