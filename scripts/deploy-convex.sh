#!/bin/bash
set -euo pipefail

: "${SITE_URL:?}"
: "${BETTER_AUTH_SECRET:?}"
: "${ACTIVITY_WORKER_TOKEN:?}"
: "${WORKER_SIGNING_SECRET:?}"

credentials=/convex/data/credentials
export CONVEX_SELF_HOSTED_URL=http://backend:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY
CONVEX_SELF_HOSTED_ADMIN_KEY=$(generate_key "$(<"$credentials/instance_name")" "$(<"$credentials/instance_secret")")

bunx convex env set SITE_URL "$SITE_URL"
bunx convex env set BETTER_AUTH_SECRET "$BETTER_AUTH_SECRET"
bunx convex env set ACTIVITY_WORKER_TOKEN "$ACTIVITY_WORKER_TOKEN"
bunx convex env set WORKER_SIGNING_SECRET "$WORKER_SIGNING_SECRET"
bunx convex env set WORKER_CONVEX_CLOUD_ORIGIN http://backend:3210
for setting in ACTIVITY_WORKER_WAKE_URLS STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PREMIUM_PRICE_ID RESEND_API_KEY RESEND_FROM_EMAIL RESEND_WEBHOOK_SECRET RESEND_TEST_MODE; do
  if [[ -n "${!setting:-}" ]]; then
    bunx convex env set "$setting" "${!setting}"
  fi
done
bun /workspace/scripts/workflow-drain.ts prepare-v2 --production
bunx convex deploy --typecheck disable
bun /workspace/scripts/workflow-drain.ts complete-v2 --production
