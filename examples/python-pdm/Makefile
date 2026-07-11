.PHONY: dev build test lint fmt typecheck clean

dev:
	pdm run dev

build:
	pdm build

test:
	pdm run pytest

lint:
	pdm run ruff check .

fmt:
	pdm run ruff format .

typecheck:
	pdm run mypy .

clean:
	rm -rf dist build .venv __pycache__
