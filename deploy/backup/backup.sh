#!/bin/sh
# Daily Postgres backup (runs in the `backup` container, postgres:16-alpine).
#   - pg_dump custom format to /backups/sdal-<UTC timestamp>.dump, verified with pg_restore --list
#   - keeps BACKUP_KEEP_DAYS days (default 14)
#   - optional off-site copy: BACKUP_UPLOAD_CMD is run with the file path as $1
#     e.g. BACKUP_UPLOAD_CMD='aws s3 cp "$1" s3://my-bucket/sdal/' (tool must exist in the image)
# Run once now:  deploy/compose.sh exec backup sh /backup/backup.sh --now
set -eu

run_backup() {
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  file="/backups/sdal-$ts.dump"
  echo "[backup] dumping to $file"
  pg_dump --format=custom --no-owner --file="$file.partial"
  pg_restore --list "$file.partial" > /dev/null # fails loudly if the dump is unreadable
  mv "$file.partial" "$file"
  echo "[backup] ok ($(du -h "$file" | cut -f1))"
  if [ -n "${BACKUP_UPLOAD_CMD:-}" ]; then
    sh -c "$BACKUP_UPLOAD_CMD" upload "$file" && echo "[backup] uploaded" || echo "[backup] UPLOAD FAILED" >&2
  fi
  find /backups -name 'sdal-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -print -delete
}

if [ "${1:-}" = "--now" ]; then
  run_backup
  exit 0
fi

echo "[backup] daily at ${BACKUP_HOUR_UTC:-21}:00 UTC, keeping ${BACKUP_KEEP_DAYS:-14} days"
while true; do
  today=$(date -u +%F)
  if [ "$(date -u +%H)" = "$(printf '%02d' "${BACKUP_HOUR_UTC:-21}")" ] && [ "$(cat /backups/.last-run 2>/dev/null || true)" != "$today" ]; then
    if run_backup; then echo "$today" > /backups/.last-run; else echo "[backup] FAILED" >&2; fi
  fi
  sleep 300
done
