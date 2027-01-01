#!/bin/sh
# Create the PostgreSQL 17 test database once. Refuse an existing target.
set -eu
if [ "$#" -ne 1 ] || [ "$1" != --create ]; then
  echo 'Usage: sh scripts/setup-tioman-rehearsal.sh --create' >&2
  exit 1
fi
cd "$(dirname "$0")/.."

local_rehearsal_psql() {
  # In particular, ignore PGHOSTADDR, PGSERVICE and any connection URLs.
  env -i PATH="$PATH" PGSSLMODE=disable psql -X -w -q -v ON_ERROR_STOP=1 \
    -h 127.0.0.1 -p 55433 -U okim_payment_test "$@"
}

# The staged-payment baseline already includes the November payment migration.
scratch=$(mktemp -d)
trap 'rm -f "$scratch/node_modules" "$scratch/baseline.ts" "$scratch/baseline.sql"; rmdir "$scratch"' EXIT
ln -s "$PWD/node_modules" "$scratch/node_modules"
git show 18b555de0f4b93b0a2d762815e37963d12352989:src/db/schema.ts > "$scratch/baseline.ts"
./node_modules/.bin/drizzle-kit export --dialect postgresql --schema "$scratch/baseline.ts" > "$scratch/baseline.sql"
grep -q '^CREATE TABLE "payment_allocations"' "$scratch/baseline.sql"

set -- "$scratch/baseline.sql" \
  src/db/migrations/20261203_tioman_booking.sql \
  src/db/migrations/20261204_tioman_trip_sales_mode.sql \
  src/db/migrations/20261203_tioman_finance.sql \
  src/db/migrations/20261203_tioman_rewards.sql \
  src/db/migrations/20261206_overseas_guests.sql \
  src/db/migrations/20261207_registration_invitations.sql \
  src/db/migrations/20261207_tioman_documents.sql \
  src/db/migrations/20261207_tioman_claim_invitations.sql \
  src/db/migrations/20261208_tioman_organiser_rosters.sql \
  src/db/migrations/20261208_public_whatsapp.sql
for file do test -s "$file"; done

# CREATE DATABASE must succeed in this session before any schema SQL can run.
local_rehearsal_psql -d postgres <<'SQL'
DO $$
BEGIN
  IF (current_database(), current_user, inet_server_addr(), inet_server_port())
      IS DISTINCT FROM ('postgres'::name, 'okim_payment_test'::name, '127.0.0.1'::inet, 55433)
      OR current_setting('server_version_num')::int / 10000 <> 17 THEN
    RAISE EXCEPTION 'Expected local PostgreSQL 17 on loopback port 55433';
  END IF;
END $$;
CREATE DATABASE okim_tioman_migrated TEMPLATE template0;
SQL

for file do
  echo "Applying $(basename "$file")"
  local_rehearsal_psql -d okim_tioman_migrated -f "$file"
done
TIOMAN_REHEARSAL=migrated node -e "require('./tests/support/tioman-local.cjs').openTiomanLocal().then(pool => pool.end())"
