#!/usr/bin/env bash
# Cloudflare Pages build: no compile step, just copy the site into dist/.
# functions/ at the repo root is picked up by Pages automatically.
set -euo pipefail
rm -rf dist
mkdir -p dist
cp -r index.html css js data icons manifest.webmanifest sw.js _headers dist/

# Cache-bust: stamp every local script/stylesheet URL with the commit, so a deploy never
# pairs new HTML with yesterday's cached JavaScript.
v="${CF_PAGES_COMMIT_SHA:-$(date +%s)}"
v="${v:0:8}"
sed -i -E "s#(src|href)=\"((js|css|data)/[^\"?]+)\"#\1=\"\2?v=${v}\"#g" dist/index.html
echo "built dist/ (assets stamped v=${v})"
