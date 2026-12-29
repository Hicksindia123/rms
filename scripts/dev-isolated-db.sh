#!/usr/bin/env bash
# DEC-104: disposable, memory-capped test database, isolated from the live server (project rms-prod).
#   scripts/dev-isolated-db.sh up      create the container, apply migrations + seeds
#   scripts/dev-isolated-db.sh apply FILE...   apply more migration files
#   scripts/dev-isolated-db.sh down    remove the container (only rms-dev-*)
# Only Postgres stays running. Auth / storage images run once to create their schemas.
# Tests: TEST_DATABASE_URL=postgresql+psycopg://postgres:postgres@127.0.0.1:54322/postgres
set -euo pipefail
export MSYS_NO_PATHCONV=1
NAME=rms-dev-db NET=rms-dev-net PORT=54322
PG=supabase/postgres:17.6.1.136 AUTH=supabase/gotrue:v2.189.0 STORAGE=supabase/storage-api:v1.60.4
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SECRET=dev-only-secret-dev-only-secret-dev-only

[ "$PORT" != 55432 ] || { echo "refusing: 55432 is the live database" >&2; exit 1; }
guard() {
  local project; project=$(docker inspect "$NAME" --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)
  [ -z "$project" ] || { echo "refusing: $NAME belongs to compose project $project" >&2; exit 1; }
}
psqlx() { docker exec -i -e PGPASSWORD=postgres "$NAME" psql -h 127.0.0.1 -U "${DBUSER:-postgres}" -d postgres -q -v ON_ERROR_STOP=1 "$@"; }
apply() { for f in "$@"; do psqlx -1 < "$f" > /dev/null 2> /tmp/rms-dev-db.err || { echo "FAILED $f"; tail -5 /tmp/rms-dev-db.err; exit 1; }; done; }

case "${1:-}" in
  up)
    guard; docker rm -fv "$NAME" >/dev/null 2>&1 || true
    docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null
    docker run -d --name "$NAME" --network "$NET" --memory 1200m --memory-swap 1200m --cpus 2 \
      -p 127.0.0.1:$PORT:5432 -e POSTGRES_PASSWORD=postgres -e JWT_SECRET=$SECRET -e JWT_EXP=3600 "$PG" \
      postgres -c config_file=/etc/postgresql/postgresql.conf -c shared_buffers=128MB -c max_connections=60 \
      -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
    for _ in $(seq 1 60); do DBUSER=supabase_admin psqlx -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
    for r in supabase_auth_admin supabase_storage_admin authenticator postgres; do
      echo "alter user $r with password 'postgres';"; done | DBUSER=supabase_admin psqlx
    docker run --rm --network "$NET" --memory 200m -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_JWT_SECRET=$SECRET \
      -e GOTRUE_SITE_URL=http://localhost -e API_EXTERNAL_URL=http://localhost \
      -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:postgres@$NAME:5432/postgres" "$AUTH" auth migrate >/dev/null 2>&1
    docker run -d --rm --name rms-dev-storage --network "$NET" --memory 400m -e ANON_KEY=x -e SERVICE_KEY=x \
      -e AUTH_JWT_SECRET=$SECRET -e DATABASE_URL="postgres://supabase_storage_admin:postgres@$NAME:5432/postgres" \
      -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/tmp -e FILE_SIZE_LIMIT=52428800 -e TENANT_ID=stub \
      -e REGION=stub -e GLOBAL_S3_BUCKET=stub -e POSTGREST_URL=http://x "$STORAGE" >/dev/null
    for _ in $(seq 1 60); do
      n=$(DBUSER=supabase_admin psqlx -Atc "select count(*) from information_schema.columns where table_schema='storage' and table_name='buckets' and column_name='allowed_mime_types'" 2>/dev/null || echo 0)
      [ "$n" = 1 ] && docker logs rms-dev-storage 2>&1 | grep -qi 'listening\|started' && break; sleep 1; done
    docker stop -t 2 rms-dev-storage >/dev/null 2>&1 || true
    apply "$ROOT"/supabase/migrations/*.sql
    for s in seed seed_stations seed_parties seed_products seed_bp_monitors seed_oximeters; do apply "$ROOT/supabase/$s.sql"; done
    # The image's role hook (supautils) crashes on some GRANTs the concurrency tests make in a copied
    # database: it is only needed while the migrations run.
    docker exec -u root "$NAME" sh -c "echo \"session_preload_libraries = ''\" >> /etc/postgresql/postgresql.conf"
    echo "grant set on parameter session_replication_role to postgres; select pg_reload_conf();" | DBUSER=supabase_admin psqlx >/dev/null
    echo "rms-dev-db ready on 127.0.0.1:$PORT" ;;
  apply) shift; guard; apply "$@" ;;
  down) guard; docker rm -fv "$NAME" >/dev/null; docker network rm "$NET" >/dev/null 2>&1 || true ;;
  *) sed -n 2,8p "$0"; exit 2 ;;
esac
