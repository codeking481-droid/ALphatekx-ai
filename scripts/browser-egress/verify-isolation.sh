#!/usr/bin/env bash
# Verify Biz Browser isolation layers on the host. Read-only unless
# --probe is passed (probe = short-timeout connection attempts AS the
# browser user to loopback/metadata/private targets; all must FAIL).
set -uo pipefail

BROWSER_USER="${BIZ_BROWSER_RUN_AS_USER:-bizbrowser}"
PROFILE_ROOT="${BIZ_BROWSER_PROFILE_ROOT:-/var/lib/biz-browser/profiles}"
PROXY_PORT="${BIZ_BROWSER_EGRESS_PROXY_PORT:-3129}"
PROBE=0
[[ "${1:-}" == "--probe" ]] && PROBE=1
FAIL=0

check() { # name, ok(0/1), detail
  if [[ "$2" == 0 ]]; then echo "PASS  $1 — $3"; else echo "FAIL  $1 — $3"; FAIL=1; fi
}

if id "$BROWSER_USER" >/dev/null 2>&1; then
  check "browser user" 0 "$BROWSER_USER uid=$(id -u "$BROWSER_USER") shell=$(getent passwd "$BROWSER_USER" | cut -d: -f7)"
else
  check "browser user" 1 "$BROWSER_USER does not exist (run setup --apply)"
fi

if [[ -d "$PROFILE_ROOT" ]]; then
  PERMS="$(stat -c '%a %U' "$PROFILE_ROOT")"
  [[ "$PERMS" == "711 $BROWSER_USER" ]] && OK=0 || OK=1
  check "profile root" "$OK" "$PROFILE_ROOT perms/owner: $PERMS (want: 711 $BROWSER_USER)"
else
  check "profile root" 1 "$PROFILE_ROOT missing"
fi

if command -v nft >/dev/null 2>&1 && nft list table inet biz_browser >/dev/null 2>&1; then
  check "nftables table" 0 "inet biz_browser loaded"
  nft list table inet biz_browser | grep -E 'skuid|dport|counter drop' | sed 's/^/      /'
else
  check "nftables table" 1 "inet biz_browser not loaded (setup --apply-firewall)"
fi

if ss -ltnH "sport = :$PROXY_PORT" 2>/dev/null | grep -q '127.0.0.1'; then
  check "egress proxy" 0 "listening on 127.0.0.1:$PROXY_PORT"
else
  check "egress proxy" 1 "nothing on 127.0.0.1:$PROXY_PORT (app down, or ephemeral port in use)"
fi

if [[ "$PROBE" == 1 ]]; then
  # Probes must run as root: sudoers only allows the chromium binary, so a
  # non-root probe would be sudo-denied and falsely counted as blocked.
  if [[ "$(id -u)" != 0 ]]; then
    echo "FAIL  probe — must run as root (sudo -n would be denied and false-pass)"
    exit 1
  fi
  echo "Probing as $BROWSER_USER (every attempt must fail to connect):"
  for target in "127.0.0.1:3001" "127.0.0.1:5432" "127.0.0.1:11434" \
                "169.254.169.254:80" "10.0.0.1:443" "192.168.1.1:443" "[::1]:3001"; do
    if runuser -u "$BROWSER_USER" -- timeout 3 bash -c "exec 3<>/dev/tcp/${target%:*}/${target##*:}" 2>/dev/null; then
      check "probe $target" 1 "CONNECTED — isolation broken"
    else
      check "probe $target" 0 "blocked/unreachable"
    fi
  done
fi

exit "$FAIL"
