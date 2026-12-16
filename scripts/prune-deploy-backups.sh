#!/usr/bin/env bash
# Keep only the newest N Biz deploy backups (default 3) so full-copy
# backups can never fill the Oracle disk again (2026-12-16: 25 copies,
# 99% disk, 567M free). Newest = latest embedded timestamp in the name,
# falling back to mtime. Never touches the live app or .env.
# Usage: prune-deploy-backups.sh [--dry-run] [keep]
set -euo pipefail
DRY=0; KEEP=3
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    [0-9]*) KEEP="$arg" ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done
cd "${BIZ_BACKUP_HOME:-$HOME}"
mapfile -t backups < <(for d in alphatekx-ai-backup*; do [[ -e "$d" ]] || continue; ts=$(echo "$d" | grep -oE '20[0-9]{6}-[0-9]{6}' | tail -1); echo "${ts:-00000000-000000} $d"; done | sort -r | cut -d' ' -f2-)
echo "deploy backups: ${#backups[@]} (keeping newest $KEEP)"
for ((i=KEEP; i<${#backups[@]}; i++)); do
  if [[ "$DRY" == 1 ]]; then echo "would prune ${backups[i]}"; else echo "prune ${backups[i]}"; rm -rf -- "${backups[i]}"; fi
done
df -h / | tail -1
