#!/bin/sh
# Production server on port 3000, served from .next-prod (separate from the dev
# server's .next). Builds only when there is no build yet; after code changes run
# `npm run rebuild` and restart. Experts and memory are read at runtime.
set -e
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-prod

pkill -f "next dev" 2>/dev/null || true
pkill -f "next-server" 2>/dev/null || true

if [ ! -f .next-prod/BUILD_ID ]; then
  npm run build
fi
exec npx next start -p 3000
