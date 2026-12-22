#!/usr/bin/env bash
# Narrow sudo helper for Biz Browser profile dirs owned by the
# dedicated browser user. Installed root-owned by
# setup-biz-browser-user.sh; sudoers allows the app user to run ONLY
# this helper as root.
#   ensure-profile-dir.sh <sha256|eph-...>          create dir
#   ensure-profile-dir.sh --remove <eph-...>        remove ephemeral dir
#   ensure-profile-dir.sh --clear-lock <name>       remove Singleton*
#                                                   locks if no Chromium
#                                                   owns the profile
#   ensure-profile-dir.sh --prune-ephemeral <hours> remove eph-* dirs
#                                                   older than N hours
# Names are bare hashed/ephemeral dir names, so it can never
# create/traverse/remove arbitrary paths.
set -euo pipefail
PROFILE_ROOT="${BIZ_BROWSER_PROFILE_ROOT:-/var/lib/biz-browser/profiles}"
BROWSER_USER="${BIZ_BROWSER_RUN_AS_USER:-bizbrowser}"
case "$PROFILE_ROOT" in
  /var/lib/biz-browser/*) ;;
  *) echo "refusing: unexpected profile root $PROFILE_ROOT" >&2; exit 2 ;;
esac

valid_name() { [[ "$1" =~ ^[a-f0-9]{64}$ || "$1" =~ ^eph-[a-f0-9]{32}$ ]]; }
profile_in_use() {
  # A live Chromium for this exact profile dir?
  pgrep -u "$BROWSER_USER" -f -- "--user-data-dir=$PROFILE_ROOT/$1( |$)" >/dev/null 2>&1
}

MODE="${1:-}"
case "$MODE" in
  --remove)
    NAME="${2:-}"
    if [[ ! "$NAME" =~ ^eph-[a-f0-9]{32}$ ]]; then
      echo "refusing: only ephemeral profile dirs are removable" >&2; exit 2
    fi
    DIR="$PROFILE_ROOT/$NAME"
    if [[ -L "$DIR" ]]; then echo "refusing: profile dir is a symlink" >&2; exit 1; fi
    if profile_in_use "$NAME"; then echo "refusing: profile still in use" >&2; exit 1; fi
    rm -rf -- "$DIR"
    ;;
  --clear-lock)
    NAME="${2:-}"
    if ! valid_name "$NAME"; then echo "refusing: bad profile dir name" >&2; exit 2; fi
    DIR="$PROFILE_ROOT/$NAME"
    if [[ -L "$DIR" ]]; then echo "refusing: profile dir is a symlink" >&2; exit 1; fi
    if profile_in_use "$NAME"; then echo "profile in use; locks kept" >&2; exit 1; fi
    rm -f -- "$DIR/SingletonLock" "$DIR/SingletonCookie" "$DIR/SingletonSocket"
    ;;
  --prune-ephemeral)
    HOURS="${2:-24}"
    if [[ ! "$HOURS" =~ ^[0-9]{1,4}$ ]]; then echo "refusing: bad hours" >&2; exit 2; fi
    find "$PROFILE_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'eph-*' \
      -mmin "+$((HOURS * 60))" -print0 |
    while IFS= read -r -d '' DIR; do
      NAME="$(basename "$DIR")"
      valid_name "$NAME" || continue
      profile_in_use "$NAME" && continue
      rm -rf -- "$DIR"
    done
    ;;
  *)
    NAME="$MODE"
    if ! valid_name "$NAME"; then
      echo "refusing: profile dir name must be sha256 hex or eph-<32 hex>" >&2; exit 2
    fi
    DIR="$PROFILE_ROOT/$NAME"
    if [[ -L "$DIR" ]]; then echo "refusing: profile dir is a symlink" >&2; exit 1; fi
    install -d -m 0700 -o "$BROWSER_USER" -g "$BROWSER_USER" "$DIR"
    ;;
esac
