.PHONY: dev-backend dev-frontend build test fmt fmt-check lint openapi contracts e2e release release-memoryd ci

dev-backend:
	cargo run -p sentinel-server -- serve --dev-seed

dev-frontend:
	pnpm --dir dashboard run dev

openapi:
	cargo run -p sentinel-server -- openapi --output dashboard/openapi.json

contracts: openapi
	pnpm --dir dashboard run generate:api

fmt:
	cargo fmt --all
	pnpm --dir dashboard run format

fmt-check:
	cargo fmt --all -- --check
	pnpm --dir dashboard run format:check

lint:
	cargo clippy --workspace --all-targets -- -D warnings
	pnpm --dir dashboard run lint
	pnpm --dir dashboard run typecheck

test-rust:
	cargo test --workspace

test-frontend:
	pnpm --dir dashboard run test

test: test-rust test-frontend

build-frontend:
	pnpm --dir dashboard run build

release: build-frontend
	cargo build --release -p sentinel-server --bin sentinel -p sentinel-memory-bank --bin sentinel-memoryd

release-memoryd:
	cargo build --release -p sentinel-memory-bank --bin sentinel-memoryd

e2e:
	pnpm --dir dashboard run test:e2e

ci: fmt-check lint test build-frontend
	cargo check --workspace --all-targets
