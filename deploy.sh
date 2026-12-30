#!/usr/bin/env bash
# Deploys the refresh Worker and the Pages site.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, from the environment or from
# ../cloudflare.txt (KEY=value lines, kept outside the repo). With both set, wrangler
# ignores any OAuth login on the machine, so a deploy cannot land in another account.
set -euo pipefail
cd "$(dirname "$0")"
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && [ -f ../cloudflare.txt ]; then
  while IFS='=' read -r k v; do
    case "$k" in CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID) export "$k=$(printf %s "$v" | tr -d '\r ')";; esac
  done < ../cloudflare.txt
fi
: "${CLOUDFLARE_API_TOKEN:?not set}" "${CLOUDFLARE_ACCOUNT_ID:?not set}"
export WRANGLER_HIDE_BANNER=true
(cd refresher && npx --yes wrangler@4 deploy)
(cd site && npx --yes wrangler@4 pages deploy --branch main --commit-dirty=true)
