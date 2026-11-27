#!/usr/bin/env bash
# Cloudflare Pages build: no compile step, just copy the site into dist/.
# functions/ at the repo root is picked up by Pages automatically.
set -euo pipefail
rm -rf dist
mkdir -p dist
cp -r index.html css js data _headers dist/
