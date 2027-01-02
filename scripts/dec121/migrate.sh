#!/usr/bin/env bash
# DEC-121: historical online returns of 28-12-2026 and 29-12-2026.
#   scripts/dec121/migrate.sh export  <container> <database>   the records as they are now, as CSV
#   scripts/dec121/migrate.sh preview <container> <database>   run everything, print the report, undo it
#   scripts/dec121/migrate.sh apply   <container> <database>   run it for good (needs DEC121_APPROVED=yes)
#   scripts/dec121/migrate.sh report  <container> <database>   the report of the present state
# Live: container supabase-db, database postgres, after `rms.ps1 backup` and `rms.ps1 update`.
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && pwd)"
CMD="${1:?export, preview, apply or report}" C="${2:?container}" DB="${3:?database}"
OUT="$HERE/../../backups/dec121/$(date +%Y%m%d-%H%M%S)-$CMD"; mkdir -p "$OUT"
q() { docker exec -i ${RO:+-e PGOPTIONS="$RO"} -e PGPASSWORD="${PGPASSWORD:-}" "$C" psql -h "${PGHOST_IN:-/var/run/postgresql}" -U postgres -d "$DB" -X -q -v ON_ERROR_STOP=1 -P pager=off "$@"; }
READONLY='-c default_transaction_read_only=on'
case "$CMD" in
  export)
    docker exec "$C" mkdir -p /tmp/dec121; RO=$READONLY q < "$HERE/export.sql"
    for f in returns handovers stock_movements stock_balances; do docker exec "$C" cat "/tmp/dec121/$f.csv" > "$OUT/$f.csv"; done
    wc -l "$OUT"/*.csv ;;
  preview) { echo 'begin;'; cat "$HERE/migrate.sql" "$HERE/report.sql"; echo 'rollback;'; } | q 2>&1 | tee "$OUT/preview.txt" ;;
  apply)
    [ "${DEC121_APPROVED:-}" = yes ] || { echo "refusing: approve the preview first, then set DEC121_APPROVED=yes" >&2; exit 1; }
    { echo 'begin;'; cat "$HERE/migrate.sql" "$HERE/report.sql"; echo 'commit;'; } | q 2>&1 | tee "$OUT/applied.txt" ;;
  report) RO=$READONLY q < "$HERE/report.sql" | tee "$OUT/report.txt" ;;
  *) sed -n 2,8p "$0"; exit 2 ;;
esac
echo "saved in backups/dec121/$(basename "$OUT")"
