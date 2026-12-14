#!/usr/bin/env bash
# Certbot renewal check/fix for the Oracle host.
#
# Default mode is check-only: list certificates, confirm the renewal
# timer exists, and run `certbot renew --dry-run` (staging simulation,
# no real certificate is issued or replaced). `--apply` performs the
# real renewal and reloads nginx. `--dry-run` prints the planned
# commands and executes nothing (used by tests).
#
# NOT YET APPLIED on Oracle (Phase 4 runbook in DEPLOY.md).
#
# Environment:
#   CERTBOT_BIN     default certbot
#   NGINX_BIN       default nginx
#   WEB_SERVER      default nginx (systemd unit to reload on --apply)
set -euo pipefail

DRY_RUN=0
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --apply) APPLY=1 ;;
    *) echo "Unknown argument: $arg (supported: --dry-run, --apply)" >&2; exit 2 ;;
  esac
done

CERTBOT_BIN="${CERTBOT_BIN:-certbot}"
NGINX_BIN="${NGINX_BIN:-nginx}"
WEB_SERVER="${WEB_SERVER:-nginx}"

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'DRY-RUN: %s\n' "$*"
  else
    "$@"
  fi
}

run "$CERTBOT_BIN" certificates
run systemctl list-timers 'certbot*' --no-pager
run systemctl is-enabled certbot.timer
if [[ "$APPLY" == 1 ]]; then
  # Real renewal only on explicit --apply, then validate + reload nginx.
  run "$CERTBOT_BIN" renew --non-interactive
  run "$NGINX_BIN" -t
  run systemctl reload "$WEB_SERVER"
else
  # Safe simulation against the staging CA; proves renewal would work.
  run "$CERTBOT_BIN" renew --dry-run --non-interactive
  echo "Check only: re-run with --apply to renew for real and reload ${WEB_SERVER}."
fi
echo "Certbot renewal check planned$([[ "$DRY_RUN" == 1 ]] && echo ' [dry-run: nothing executed]')"
