# Slop Pacer developer tasks.
# Uses pnpm when available, otherwise falls back to npm.

PKG := $(shell command -v pnpm >/dev/null 2>&1 && echo pnpm || echo npm)

.DEFAULT_GOAL := help
.PHONY: help install build dev test test-watch typecheck clean

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "} {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies
	$(PKG) install

build: ## Type-check and build the extension into dist/
	$(PKG) run build

dev: ## Rebuild on change (vite watch)
	$(PKG) run dev

test: ## Run the test suite once
	$(PKG) run test

test-watch: ## Run tests in watch mode
	$(PKG) run test:watch

typecheck: ## Type-check without emitting
	$(PKG) run typecheck

clean: ## Remove build output
	rm -rf dist
