#!/usr/bin/env bash
# Set up the dedicated Biz Browser OS user + egress firewall.
#
# SAFE BY DEFAULT: without flags this only PRINTS what it would do.
#   --apply           create user/dirs/sudoers (needs root)
#   --apply-firewall  also render + load the nftables table (needs root;
#                     validates with `nft -c` first, backs up the current
#                     ruleset, and is a separate explicit step)
# Nothing here runs from app code or deploys automatically.
#
# Env: BIZ_BROWSER_RUN_AS_USER (bizbrowser), BIZ_BROWSER_PROFILE_ROOT
#      (/var/lib/biz-browser/profiles), BIZ_BROWSER_EGRESS_PROXY_PORT
#      (3129 — set the same fixed port in the app env so the firewall
#      rule matches), BIZ_BROWSER_DNS_SERVERS ("1.1.1.1, 8.8.8.8"),
#      BIZ_BROWSER_REAL_CHROMIUM (/usr/bin/chromium-browser),
#      BIZ_APP_USER (user running the API, default: $SUDO_USER or ubuntu)
set -euo pipefail

APPLY=0
APPLY_FIREWALL=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --apply-firewall) APPLY=1; APPLY_FIREWALL=1 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

BROWSER_USER="${BIZ_BROWSER_RUN_AS_USER:-bizbrowser}"
PROFILE_ROOT="${BIZ_BROWSER_PROFILE_ROOT:-/var/lib/biz-browser/profiles}"
PROXY_PORT="${BIZ_BROWSER_EGRESS_PROXY_PORT:-3129}"
DNS_SERVERS="${BIZ_BROWSER_DNS_SERVERS:-1.1.1.1, 8.8.8.8}"
CHROMIUM_BIN="${BIZ_BROWSER_REAL_CHROMIUM:-/usr/bin/chromium-browser}"
APP_USER="${BIZ_APP_USER:-${SUDO_USER:-ubuntu}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

run() {
  if [[ "$APPLY" == 1 ]]; then
    echo "+ $*"
    "$@"
  else
    echo "[dry-run] $*"
  fi
}

if [[ "$APPLY" == 1 && "$(id -u)" != 0 ]]; then
  echo "--apply needs root (sudo)." >&2
  exit 1
fi

# 1. Dedicated system user, no login shell, no home access beyond profiles.
if id "$BROWSER_USER" >/dev/null 2>&1; then
  echo "user $BROWSER_USER already exists"
else
  run useradd --system --no-create-home --shell /usr/sbin/nologin "$BROWSER_USER"
fi

# 2. Profile root owned by the browser user, owner-only.
run install -d -m 0700 "$PROFILE_ROOT"
if [[ "$APPLY" == 1 ]]; then
  run chown -R "$BROWSER_USER:$BROWSER_USER" "$(dirname "$PROFILE_ROOT")"
else
  echo "[dry-run] chown -R $BROWSER_USER:$BROWSER_USER $(dirname "$PROFILE_ROOT")"
fi

# 3. Narrow sudoers: app user may run ONLY the chromium binary as the
#    browser user (used by chromium-as-bizbrowser.sh).
SUDOERS_FILE="/etc/sudoers.d/biz-browser"
SUDOERS_LINE="$APP_USER ALL=($BROWSER_USER) NOPASSWD: $CHROMIUM_BIN"
if [[ "$APPLY" == 1 ]]; then
  echo "$SUDOERS_LINE" > "$SUDOERS_FILE.tmp"
  chmod 0440 "$SUDOERS_FILE.tmp"
  visudo -cf "$SUDOERS_FILE.tmp"
  mv "$SUDOERS_FILE.tmp" "$SUDOERS_FILE"
  echo "+ wrote $SUDOERS_FILE"
else
  echo "[dry-run] write $SUDOERS_FILE: $SUDOERS_LINE"
fi

# 4. Firewall (separate explicit step).
if [[ "$APPLY_FIREWALL" == 1 ]]; then
  command -v nft >/dev/null || { echo "nftables (nft) not installed" >&2; exit 1; }
  BROWSER_UID="$(id -u "$BROWSER_USER")"
  RENDERED="$(mktemp)"
  sed -e "s/__BIZBROWSER_UID__/$BROWSER_UID/" \
      -e "s/__PROXY_PORT__/$PROXY_PORT/" \
      -e "s/__DNS_SERVERS__/$DNS_SERVERS/" \
      "$SCRIPT_DIR/nftables-biz-browser.nft" > "$RENDERED"
  echo "rendered ruleset:"; cat "$RENDERED"
  nft -c -f "$RENDERED"   # validate before touching live rules
  BACKUP="/var/backups/nftables-before-biz-browser-$(date +%Y%m%d%H%M%S).nft"
  mkdir -p /var/backups
  nft list ruleset > "$BACKUP" || true
  echo "current ruleset backed up to $BACKUP"
  nft -f "$RENDERED"
  echo "biz_browser table loaded. Rollback: nft delete table inet biz_browser"
  echo "Persist across reboot via your distro nftables service include."
else
  echo "[dry-run] firewall not touched (pass --apply-firewall to load nftables-biz-browser.nft)"
fi

cat <<EOF

Next steps for the operator:
  1. App env: BIZ_BROWSER_EGRESS_PROXY_PORT=$PROXY_PORT
              BIZ_BROWSER_PROFILE_ROOT=$PROFILE_ROOT
              BIZ_BROWSER_RUN_AS_USER=$BROWSER_USER
              PLAYWRIGHT_CHROMIUM_PATH=$SCRIPT_DIR/chromium-as-bizbrowser.sh
  2. Restart API/worker, run a browser task, confirm pages still load.
  3. Verify: scripts/browser-egress/verify-isolation.sh --probe
  Rollback: unset PLAYWRIGHT_CHROMIUM_PATH (browser back to app user),
  nft delete table inet biz_browser, restart.
EOF
