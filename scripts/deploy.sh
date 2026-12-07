#!/usr/bin/env bash
# Run on the server, from the repo directory.
#
#   bash scripts/deploy.sh          # install + start weekly production job
#   bash scripts/deploy.sh test     # run the small validation under pm2
#
# Override the app dir if needed:
#   APP_DIR=/home/ubuntu/gdgamecdn bash scripts/deploy.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/home/gdgamecdn}"

if [[ ! -d "$APP_DIR/.git" ]]; then
  echo "repo not found at $APP_DIR"
  echo "clone it first:  git clone https://github.com/mr-zixiao/gdgamecdn.git $APP_DIR"
  exit 1
fi

cd "$APP_DIR"
npm ci
mkdir -p logs

if [[ "${1:-}" == "test" ]]; then
  pm2 delete gdgame-test >/dev/null 2>&1 || true
  pm2 start src/crawl.js \
    --name gdgame-test \
    --no-autorestart \
    -- --pages=2 --interval=2500 --jitter=500
  echo
  echo "test started. follow it with:"
  echo "  pm2 logs gdgame-test --nostream --lines 40"
  echo "then check:"
  echo "  node -e \"console.log(require('./data/index.json').total)\""
  echo "  ls data/detail/*.json | wc -l"
  exit 0
fi

pm2 start ecosystem.config.cjs
pm2 save
echo
echo "production job registered (every Monday 02:00 server time)."
echo "run 'pm2 startup' once and execute the command it prints, so it survives reboot."
