#!/bin/sh
# docker compose for production, always with .env.production. Usage: deploy/compose.sh up -d
set -eu
cd "$(dirname "$0")/.."
[ -f .env.production ] || { echo "Missing .env.production (copy .env.production.example)" >&2; exit 1; }
exec docker compose -f docker-compose.prod.yml --env-file .env.production "$@"
