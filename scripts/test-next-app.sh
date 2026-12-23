#!/bin/sh
# Installs this package in a small Next.js app, as npm would, then builds, starts and uses the app.
# Usage: sh scripts/test-next-app.sh 3    (or 4, for Payload 4). Needs `pnpm build` first.
set -eu
major=$1
root=$(cd "$(dirname "$0")/.." && pwd)
app=$(mktemp -d "${TMPDIR:-/tmp}/payload-better-auth-app.XXXXXX")
echo "App: $app"
cp -R "$root/compat/next-app/." "$app"
cp "$root/compat/next-app/payload-$major/package.json" "$root/compat/next-app/payload-$major/pnpm-lock.yaml" "$app"
cd "$app"
pnpm install --frozen-lockfile --ignore-workspace

package=node_modules/@delmaredigital/payload-better-auth
mkdir -p "$package"
(cd "$root" && pnpm pack --pack-destination "$app" >/dev/null)
tar -xzf delmaredigital-payload-better-auth-*.tgz -C "$package" --strip-components=1

export PORT="${PORT:-$(node -e "const s=require('net').createServer().listen(0,()=>{console.log(s.address().port);s.close()})")}"
export PAYLOAD_MAJOR="$major"
export NEXT_TELEMETRY_DISABLED=1
npx payload generate:importmap
NODE_ENV=development PAYLOAD_FORCE_DRIZZLE_PUSH=true npx payload run create-tables.mts
npx next build
node check.mjs
