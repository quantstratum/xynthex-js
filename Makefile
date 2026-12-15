# SPDX-License-Identifier: MIT

.PHONY: lint typecheck build test pre-push clean

lint:
	npm run lint

typecheck:
	npm run typecheck

build:
	npm run build

test:
	npm test

pre-push: lint typecheck build test

clean:
	rm -rf dist
