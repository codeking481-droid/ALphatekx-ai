#!/usr/bin/env bash
# Narrow sudo helper: create ONE per-user Biz Browser profile dir owned by
# the dedicated browser user. Installed root-owned by
# setup-biz-browser-user.sh; sudoers allows the app user to run ONLY this
# helper as root. The argument must be a bare sha256 hex dir name (the app
# hashes user ids), so it can never create/traverse arbitrary paths.
set -euo pipefail
PROFILE_ROOT="${BIZ_BROWSER_PROFILE_ROOT:-/var/lib/biz-browser/profiles}"
BROWSER_USER="${BIZ_BROWSER_RUN_AS_USER:-bizbrowser}"
NAME="${1:-}"
if [[ ! "$NAME" =~ ^[a-f0-9]{64}$ ]]; then
  echo "refusing: profile dir name must be sha256 hex" >&2
  exit 2
fi
case "$PROFILE_ROOT" in
  /var/lib/biz-browser/*) ;;
  *) echo "refusing: unexpected profile root $PROFILE_ROOT" >&2; exit 2 ;;
esac
DIR="$PROFILE_ROOT/$NAME"
if [[ -L "$DIR" ]]; then
  echo "refusing: profile dir is a symlink" >&2
  exit 1
fi
install -d -m 0700 -o "$BROWSER_USER" -g "$BROWSER_USER" "$DIR"
