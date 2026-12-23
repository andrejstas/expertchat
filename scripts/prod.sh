#!/bin/sh
# Production server on port 3000, served from .next-prod (separate from the dev
# server's .next). Builds only when there is no build yet; after code changes run
# `npm run rebuild` and restart. Experts and memory are read at runtime.
set -e
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-prod

# Free the port from this app's own dev or old prod server. Only processes
# running from this folder: other projects' Next.js servers stay up.
DIR="$(pwd -P)"
for pid in $(pgrep -f "next dev|next-server"); do
  [ "$pid" = "$$" ] && continue
  # /proc on Linux (lsof can't read other processes' cwd in the VM), lsof on macOS.
  cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  if [ "$cwd" = "$DIR" ]; then
    kill "$pid" 2>/dev/null || true
  fi
done

if [ ! -f .next-prod/BUILD_ID ]; then
  npm run build
fi
exec npx next start -p "${PORT:-3000}"
