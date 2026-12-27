.PHONY: build-dependencies

# Fetch the vendored LayerZero Stellar crates that are gitignored.
build-dependencies:
	npm ci
	npx build-utils-rust resolve --cwd . --cargo-dir .
