#!/usr/bin/env bash
# AlphaTekx/Biz rollback: restore a backup (database + uploads) and/or
# switch the `current` release symlink back to the previous release,
# then restart the API and worker.
#
# NOT YET APPLIED on Oracle (Phase 4 runbook in DEPLOY.md). Run with
# --dry-run to print the exact planned commands without executing.
#
# Usage:
#   scripts/rollback.sh --dry-run --backup /var/backups/alphatekx/<timestamp>
#   scripts/rollback.sh --backup <dir>            # real restore (destructive)
#   scripts/rollback.sh --previous-release        # symlink switch only
#
# Environment:
#   DATABASE_URL       required for a real database restore (never printed)
#   UPLOAD_DIR         default /var/lib/alphatekx/uploads
#   RELEASES_DIR       default /srv/alphatekx/releases
#   CURRENT_LINK       default /srv/alphatekx/current
#   PM2_API_NAME       default alphatekx-api
#   PM2_WORKER_NAME    default alphatekx-worker
set -euo pipefail

DRY_RUN=0
BACKUP=""
PREVIOUS_RELEASE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --backup) BACKUP="${2:?--backup needs a directory}"; shift 2 ;;
    --previous-release) PREVIOUS_RELEASE=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

UPLOAD_DIR="${UPLOAD_DIR:-/var/lib/alphatekx/uploads}"
RELEASES_DIR="${RELEASES_DIR:-/srv/alphatekx/releases}"
CURRENT_LINK="${CURRENT_LINK:-/srv/alphatekx/current}"
PM2_API_NAME="${PM2_API_NAME:-alphatekx-api}"
PM2_WORKER_NAME="${PM2_WORKER_NAME:-alphatekx-worker}"

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'DRY-RUN: %s\n' "$*"
  else
    "$@"
  fi
}

if [[ -z "$BACKUP" && "$PREVIOUS_RELEASE" != 1 ]]; then
  echo "Nothing to do: pass --backup <dir> and/or --previous-release." >&2
  exit 2
fi

if [[ -n "$BACKUP" ]]; then
  if [[ "$DRY_RUN" != 1 ]]; then
    [[ -f "${BACKUP}/database.dump" ]] || { echo "Missing ${BACKUP}/database.dump" >&2; exit 1; }
    [[ -n "${DATABASE_URL:-}" ]] || { echo "DATABASE_URL is required for a real restore." >&2; exit 1; }
  fi
  # Stop writers before restoring so no job writes into a half-restored DB.
  run pm2 stop "$PM2_WORKER_NAME" "$PM2_API_NAME"
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'DRY-RUN: pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" %s/database.dump (value redacted)\n' "$BACKUP"
  else
    pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "${BACKUP}/database.dump"
  fi
  run tar --extract --gzip --file "${BACKUP}/uploads.tar.gz" --directory "$(dirname "$UPLOAD_DIR")"
fi

if [[ "$PREVIOUS_RELEASE" == 1 ]]; then
  # Previous release = newest release dir that is not the current target.
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'DRY-RUN: PREVIOUS=$(ls -1dt %s/*/ | grep -v "$(readlink -f %s)" | head -n1)\n' "$RELEASES_DIR" "$CURRENT_LINK"
    printf 'DRY-RUN: ln -sfn "$PREVIOUS" %s\n' "$CURRENT_LINK"
  else
    CURRENT_TARGET="$(readlink -f "$CURRENT_LINK" || true)"
    PREVIOUS="$(ls -1dt "${RELEASES_DIR}"/*/ | grep -v "^${CURRENT_TARGET}/\$" | head -n1 || true)"
    [[ -n "$PREVIOUS" ]] || { echo "No previous release found under ${RELEASES_DIR}." >&2; exit 1; }
    ln -sfn "${PREVIOUS%/}" "$CURRENT_LINK"
    echo "current -> ${PREVIOUS%/}"
  fi
fi

run pm2 restart "$PM2_API_NAME" "$PM2_WORKER_NAME"
run curl -fsS --max-time 10 http://127.0.0.1:3001/api/health
echo "Rollback planned$([[ "$DRY_RUN" == 1 ]] && echo ' [dry-run: nothing executed]')"
