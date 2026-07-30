# Slop Pacer developer tasks.
# Requires Bun 1.3.14.

ARCHIVE = slop-pacer-v$(shell bun -p "require('./package.json').version").zip

.DEFAULT_GOAL := help
.PHONY: help install build dev test test-watch typecheck clean package release

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "} {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies
	bun install

build: ## Type-check and build the extension into dist/
	bun run build

dev: ## Rebuild on change (vite watch)
	bun run dev

test: ## Run the test suite once
	bun run test

test-watch: ## Run tests in watch mode
	bun run test:watch

typecheck: ## Type-check without emitting
	bun run typecheck

clean: ## Remove build output
	rm -rf dist

package: ## Test, build, and package a release archive
	bun install --frozen-lockfile
	bun run test
	bun run build
	archive="$(ARCHIVE)"; rm -f "$$archive" && cd dist && zip -qr "../$$archive" .

release: ## Validate and publish the current version tag
	./scripts/release.sh
