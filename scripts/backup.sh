#!/usr/bin/env bash
# AlphaTekx/Biz backup: PostgreSQL dump + uploads/workspace tarball,
# timestamped, with retention pruning.
#
# NOT YET APPLIED on Oracle (Phase 4 runbook in DEPLOY.md). Run with
# --dry-run to print the exact planned commands without executing.
#
# Environment:
#   DATABASE_URL     required for a real run (never printed)
#   BACKUP_DIR       default /var/backups/alphatekx
#   UPLOAD_DIR       default /var/lib/alphatekx/uploads
#   WORKSPACE_DIR    default /var/lib/alphatekx/workspace (skipped if absent)
#   RETENTION_DAYS   default 14
set -euo pipefail

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "Unknown argument: $arg (only --dry-run is supported)" >&2; exit 2 ;;
  esac
done

BACKUP_DIR="${BACKUP_DIR:-/var/backups/alphatekx}"
UPLOAD_DIR="${UPLOAD_DIR:-/var/lib/alphatekx/uploads}"
WORKSPACE_DIR="${WORKSPACE_DIR:-/var/lib/alphatekx/workspace}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_DIR="${BACKUP_DIR}/${TIMESTAMP}"

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'DRY-RUN: %s\n' "$*"
  else
    "$@"
  fi
}

if [[ "$DRY_RUN" != 1 && -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required for a real backup run." >&2
  exit 1
fi

run mkdir -p "$TARGET_DIR"
# DATABASE_URL is passed through the environment, never echoed.
if [[ "$DRY_RUN" == 1 ]]; then
  printf 'DRY-RUN: pg_dump --format=custom --no-owner --file=%s/database.dump "$DATABASE_URL" (value redacted)\n' "$TARGET_DIR"
else
  pg_dump --format=custom --no-owner --file="${TARGET_DIR}/database.dump" "$DATABASE_URL"
fi
run tar --create --gzip --file "${TARGET_DIR}/uploads.tar.gz" --directory "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
if [[ "$DRY_RUN" == 1 || -d "$WORKSPACE_DIR" ]]; then
  run tar --create --gzip --file "${TARGET_DIR}/workspace.tar.gz" --directory "$(dirname "$WORKSPACE_DIR")" "$(basename "$WORKSPACE_DIR")"
fi
# Verify the dump is readable before calling the backup done.
run pg_restore --list "${TARGET_DIR}/database.dump"
run sha256sum "${TARGET_DIR}/database.dump" "${TARGET_DIR}/uploads.tar.gz"
# Retention: prune backup directories older than RETENTION_DAYS.
run find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime "+${RETENTION_DAYS}" -exec rm -rf {} +
echo "Backup ${TIMESTAMP} planned at ${TARGET_DIR} (retention ${RETENTION_DAYS} days)$([[ "$DRY_RUN" == 1 ]] && echo ' [dry-run: nothing executed]')"
