#!/bin/sh
# Restores a backup into the running database. STOPS THE APP FIRST.
#   deploy/backup/restore.sh backups/sdal-20261014T210000Z.dump
set -eu
cd "$(dirname "$0")/../.."
file="${1:?Usage: deploy/backup/restore.sh backups/sdal-<timestamp>.dump}"
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }
printf "This replaces ALL data in the production database with %s. Type 'restore' to continue: " "$file"
read -r answer
[ "$answer" = "restore" ] || { echo "Cancelled."; exit 1; }
deploy/compose.sh stop app scheduler nginx
name=$(basename "$file")
# runs inside the backup container, which has PGHOST/PGUSER/PGPASSWORD/PGDATABASE set
deploy/compose.sh exec -T backup sh -c "pg_restore --clean --if-exists --no-owner --dbname=\"\$PGDATABASE\" /backups/$name"
deploy/compose.sh up -d
echo "Restored $file."
