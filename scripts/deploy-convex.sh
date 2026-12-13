#!/bin/bash
set -euo pipefail

: "${SITE_URL:?}"
: "${BETTER_AUTH_SECRET:?}"
: "${ACTIVITY_WORKER_TOKEN:?}"
: "${WORKER_SIGNING_SECRET:?}"

# The development overlay leaves these unset so dev:setup owns local credentials.
# An empty production set explicitly disables previously configured live vocals.
if [[ -n "${LIVEKIT_URL:-}${LIVEKIT_API_KEY:-}${LIVEKIT_API_SECRET:-}" ]]; then
  : "${LIVEKIT_URL:?}" "${LIVEKIT_API_KEY:?}" "${LIVEKIT_API_SECRET:?}"
  if [[ "$LIVEKIT_URL" != wss://* ]]; then
    echo "LIVEKIT_URL must be a public wss:// endpoint" >&2
    exit 1
  fi
fi

credentials=/convex/data/credentials
export CONVEX_SELF_HOSTED_URL=http://backend:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY
CONVEX_SELF_HOSTED_ADMIN_KEY=$(generate_key "$(<"$credentials/instance_name")" "$(<"$credentials/instance_secret")")

bunx convex env set SITE_URL "$SITE_URL"
bunx convex env set BETTER_AUTH_SECRET "$BETTER_AUTH_SECRET"
bunx convex env set ACTIVITY_WORKER_TOKEN "$ACTIVITY_WORKER_TOKEN"
bunx convex env set WORKER_SIGNING_SECRET "$WORKER_SIGNING_SECRET"
bunx convex env set WORKER_CONVEX_CLOUD_ORIGIN http://backend:3210
if [[ -v LIVEKIT_URL ]]; then
  printf 'LIVEKIT_URL=%s\nLIVEKIT_API_KEY=%s\nLIVEKIT_API_SECRET=%s\n' \
    "$LIVEKIT_URL" "${LIVEKIT_API_KEY:-}" "${LIVEKIT_API_SECRET:-}" | bunx convex env set --force
fi
for setting in ACTIVITY_WORKER_WAKE_URLS STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PREMIUM_PRICE_ID RESEND_API_KEY RESEND_FROM_EMAIL RESEND_WEBHOOK_SECRET RESEND_TEST_MODE; do
  if [[ -n "${!setting:-}" ]]; then
    bunx convex env set "$setting" "${!setting}"
  fi
done
bun /workspace/scripts/workflow-drain.ts prepare-v2 --production
bunx convex deploy --typecheck disable
bun /workspace/scripts/workflow-drain.ts complete-v2 --production
