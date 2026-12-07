#!/usr/bin/env bash
# Prepares a NocoBase 2.2.53 app with this plugin (installed from the release archive,
# as Plugin Manager would) for the browser tests, on a fresh
# database, and starts it in the background.
#
#   scripts/e2e-app.sh <app-dir>
#
# Environment: DB_HOST, DB_PORT, DB_DATABASE, DB_USER, DB_PASSWORD (PostgreSQL), APP_PORT.
# The app is created on first use (`create-nocobase-app`, then `yarn install`) and its
# database is reinstalled on every run, so the tests always start from nothing.
set -euo pipefail

APP_ARG=${1:?usage: scripts/e2e-app.sh <app-dir>}
# Absolute path without GNU-only `realpath -m` (macOS has BSD realpath).
mkdir -p "$(dirname "$APP_ARG")"
APP_DIR="$(cd "$(dirname "$APP_ARG")" && pwd)/$(basename "$APP_ARG")"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export DB_DIALECT=postgres
export DB_HOST=${DB_HOST:-127.0.0.1}
export DB_PORT=${DB_PORT:-5432}
export DB_DATABASE=${DB_DATABASE:-mhd_e2e}
export DB_USER=${DB_USER:-nocobase}
export DB_PASSWORD=${DB_PASSWORD:-nocobase}
export APP_PORT=${APP_PORT:-13000}

if [ ! -d "$APP_DIR/node_modules" ]; then
  (cd "$(dirname "$APP_DIR")" && npx -y create-nocobase-app@2.2.53 "$(basename "$APP_DIR")" -d postgres \
    -e DB_HOST="$DB_HOST" -e DB_PORT="$DB_PORT" -e DB_DATABASE="$DB_DATABASE" \
    -e DB_USER="$DB_USER" -e DB_PASSWORD="$DB_PASSWORD")
  # xlsx is fetched from cdn.sheetjs.com by default; the npm release works everywhere.
  node -e '
    const fs = require("fs"); const p = process.argv[1] + "/package.json";
    const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
    pkg.resolutions = { ...(pkg.resolutions || {}), xlsx: "npm:xlsx@0.18.5" };
    fs.writeFileSync(p, JSON.stringify(pkg, null, 2));
  ' "$APP_DIR"
  (cd "$APP_DIR" && yarn install --network-timeout 600000)
fi

# The release archive, so the tests exercise exactly what users install.
(cd "$ROOT" && npm run package)
TGZ=$(ls "$ROOT"/release/*.tgz)

cd "$APP_DIR"
yarn nocobase install -f
PLUGIN_DIR=storage/plugins/@mhd/plugin-inventory
rm -rf "$PLUGIN_DIR" && mkdir -p "$PLUGIN_DIR"
tar -xzf "$TGZ" -C "$PLUGIN_DIR" --strip-components=1
yarn nocobase pm enable @mhd/plugin-inventory

nohup yarn start > "$APP_DIR/e2e-app.log" 2>&1 &
for _ in $(seq 1 90); do
  if curl -sf --noproxy '*' "http://127.0.0.1:$APP_PORT/api/app:getInfo" > /dev/null; then
    echo "NocoBase is ready on port $APP_PORT"
    exit 0
  fi
  sleep 2
done
tail -n 50 "$APP_DIR/e2e-app.log"
exit 1
