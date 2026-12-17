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
#      rule matches),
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
CHROMIUM_BIN="${BIZ_BROWSER_REAL_CHROMIUM:-/usr/bin/chromium-browser}"
APP_USER="${BIZ_APP_USER:-${SUDO_USER:-ubuntu}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Validate everything interpolated into sudoers/nft before any use.
[[ "$BROWSER_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || { echo "bad BIZ_BROWSER_RUN_AS_USER" >&2; exit 2; }
[[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || { echo "bad BIZ_APP_USER" >&2; exit 2; }
[[ "$CHROMIUM_BIN" =~ ^/[A-Za-z0-9/._-]+$ ]] || { echo "bad BIZ_BROWSER_REAL_CHROMIUM" >&2; exit 2; }
[[ "$PROFILE_ROOT" == /var/lib/biz-browser/* ]] || { echo "profile root must be under /var/lib/biz-browser/" >&2; exit 2; }
[[ "$PROXY_PORT" =~ ^[0-9]+$ ]] && (( PROXY_PORT >= 1024 && PROXY_PORT <= 65535 )) || { echo "bad proxy port" >&2; exit 2; }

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

# 2. Profile root owned by the browser user. 0711: app user may traverse
# to a known hashed per-user dir (lstat) but cannot list/create; creation
# goes through the narrow root-owned helper below. Per-user dirs stay
# 0700 bizbrowser, so Chromium can write its own profile and no other.
run install -d -m 0711 "$PROFILE_ROOT"
run install -d -m 0700 "$(dirname "$PROFILE_ROOT")/tmp"
if [[ "$APPLY" == 1 ]]; then
  run chown "$BROWSER_USER:$BROWSER_USER" "$PROFILE_ROOT" "$(dirname "$PROFILE_ROOT")/tmp"
  run install -d -m 0755 /usr/local/lib/biz-browser
  run install -m 0755 -o root -g root "$SCRIPT_DIR/ensure-profile-dir.sh" /usr/local/lib/biz-browser/ensure-profile-dir.sh
else
  echo "[dry-run] chown $BROWSER_USER:$BROWSER_USER $PROFILE_ROOT $(dirname "$PROFILE_ROOT")/tmp"
  echo "[dry-run] install root-owned helper /usr/local/lib/biz-browser/ensure-profile-dir.sh"
fi

# 3. Narrow sudoers: app user may run ONLY the chromium binary as the
#    browser user (used by chromium-as-bizbrowser.sh).
SUDOERS_FILE="/etc/sudoers.d/biz-browser"
SUDOERS_LINE="Defaults:$APP_USER closefrom_override
$APP_USER ALL=($BROWSER_USER) NOPASSWD:SETENV: $CHROMIUM_BIN
$APP_USER ALL=(root) NOPASSWD: /usr/local/lib/biz-browser/ensure-profile-dir.sh"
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
      "$SCRIPT_DIR/nftables-biz-browser.nft" > "$RENDERED"
  echo "rendered ruleset:"; cat "$RENDERED"
  nft -c -f "$RENDERED"   # validate before touching live rules
  BACKUP="/var/backups/nftables-before-biz-browser-$(date +%Y%m%d%H%M%S).nft"
  mkdir -p /var/backups
  nft list ruleset > "$BACKUP" || true
  echo "current ruleset backed up to $BACKUP"
  # Idempotent: drop any previous table first so re-runs never duplicate.
  nft delete table inet biz_browser 2>/dev/null || true
  nft -f "$RENDERED"
  # Persist across reboot (distro nftables service includes this dir on
  # Debian/Ubuntu; harmless elsewhere).
  mkdir -p /etc/nftables.d
  install -m 0644 "$RENDERED" /etc/nftables.d/biz-browser.nft
  echo "biz_browser table loaded + persisted to /etc/nftables.d/biz-browser.nft."
  echo "Rollback: nft delete table inet biz_browser && rm /etc/nftables.d/biz-browser.nft"
else
  echo "[dry-run] firewall not touched (pass --apply-firewall to load nftables-biz-browser.nft)"
fi

cat <<EOF

Next steps for the operator:
  1. App env: BIZ_BROWSER_EGRESS_PROXY_PORT=$PROXY_PORT
              BIZ_BROWSER_PROFILE_ROOT=$PROFILE_ROOT
              BIZ_BROWSER_RUN_AS_USER=$BROWSER_USER
              PLAYWRIGHT_CHROMIUM_PATH=$SCRIPT_DIR/chromium-as-bizbrowser.sh
              BIZ_BROWSER_PROFILE_HELPER=/usr/local/lib/biz-browser/ensure-profile-dir.sh
  2. Restart API/worker, run a browser task, confirm pages still load.
  3. Verify: scripts/browser-egress/verify-isolation.sh --probe
  Rollback: unset PLAYWRIGHT_CHROMIUM_PATH (browser back to app user),
  nft delete table inet biz_browser, restart.
EOF
