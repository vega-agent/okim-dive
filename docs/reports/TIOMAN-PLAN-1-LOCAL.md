# Tioman Plan 1 local implementation and verification

## Scope and starting point

Plan 1 covers enquiry, booking, instructor availability and shop holds. The branch is `QwenWork-refactor`. Before this change all course links opened the generic contact form. Iris’s Actions tab showed the organiser, broad interest and message. An isolated browser capture established both starting conditions. The existing pure suite passed 34 tests and the local overseas regression suite passed five at baseline.

## Calendar and booking records

The unit of scheduling is an activity. A confirmed shop and named instructor serve the entire dated activity. A party records the organiser, source enquiry or direct intake channel, and the shop’s hold decision. Each participant has their own ID, optional email, quoted fee and deposit in MYR minor units. The organiser can stay on shore. Creating a booking does not create a customer account.

Iris and each delegate have separate calendars. Both scheduled overseas changes and Tioman saves obtain the same transaction lock before checking inclusive dates. Full trips and closed sales still occupy Iris. A quote reserves instructor time but does not promise shop space. An overdue hold remains visible until Iris acts. Explicit release frees the dates only when the last active party leaves.

## What Iris does

1. Open **Portal → Actions**. A website enquiry shows the contact, activity, requested dates, party size and message. Choose **Create booking**, or choose **New Tioman booking** for a WhatsApp enquiry, returning diver or walk-in.
2. Agree on actual dates and enter the named divers. Confirm both the instructor and shop. If Iris is overseas, leave those dates in place and select or add the available delegate. The conflict stays in the form so the other entries survive.
3. Record each fee, the agreed deadline and whether the shop will hold the places. Courses use a 50% deposit. Fun dives start at 50% and Iris can enter the agreed amount. Saving records the quote. The booking screen does not collect money.
4. When another party wants to join, choose the existing class explicitly. If the shop originally confirmed only two places, use **Edit class arrangements** to record the new capacity, then add the third diver. A private group must consent and the shop must confirm the extra space. A changed activity revision rejects an old form.
5. Use **Set or extend hold** or **Release places** for one party. Changing the shop or dates clears the old holds and deadlines across the class for reconfirmation. A deposit deadline on a quote alone does not reserve shop space.

## Database rehearsal

The two migrations run in the order shown below. The pre-feature baseline is the schema at `18b555d`, including staged overseas payments. All data was synthetic. The booking migration was exercised on empty and populated copies and with a forced failure. Across all three rehearsals, 12 existing tables retained their row counts and fingerprints, including one seeded overseas booking, payment, allocation and points entry in the populated cases. All foreign keys validated. The only business reference row created by the booking migration was Iris’s instructor identity. No hosted database was inspected or changed.

## Public listings and historical inventory

Courses and Tioman fun dives take an unauthenticated visitor to Contact with the selected activity. Generic contact remains available. The trip model distinguishes a scheduled departure, an on-demand listing and a historical demo. The public list and detail, booking link request and transactional reservation all use this distinction. Receipts and existing reservations keep their original trip and currency.

The sales-mode migration recognizes confirmed seed identities by ID and slug, with the sample flag for demos. These include the on-request listing, the former fixed-date weekend, the historical My Okim sample and three private payment-review samples. A fresh scheduled trip can have the same numeric ID as one of the original samples. A destination in Malaysia can also be a scheduled overseas trip, such as Sipadan. For other suspected Tioman or on-request records, the migration lists unresolved IDs and rolls back. Its header includes the read-only inventory query and the session-local table for Iris’s classifications. A hosted inventory and the owner’s classification of ambiguous rows are still needed before any hosted migration.

## Contract for Plan 2

Use the activity, party and participant IDs. The quote is denominated in sen and records the agreed course tiers. The organiser, participant and eventual payer are separate identities. Call `checkTiomanReceiptAvailability(tx, partyId, shopReconfirmed)` in the same transaction as validating capacity, securing the party and recording a transfer. A released party needs an explicit decision before accepting late money. The guard refuses reinstatement when the active roster plus the returning divers would exceed capacity. Changing a hold advances both party and class revisions so a stale reschedule cannot erase a newly negotiated hold. A quoted or overdue party requires a fresh shop confirmation. Use the current party or activity revision to detect a stale form. Recording cash, recalculating fees when a third student pays, individual completion and rewards belong to the subsequent plans.

## Final verification on 4 December 2026

| Local check | Result |
|---|---|
| Guarded Tioman database and action tests | 13 passed. Two PostgreSQL connections competed for the same instructor and a third observed the lock wait. The losing save left its original record intact. Additional tests cover idempotent conversion, class capacity, stale holds, third-party joins, sales mode, reseeding collisions and a late return after all places were taken. |
| Production-build Chromium journeys | 11 passed. Public choices and authenticated portal submission ran in English and Simplified Chinese at 390px and 1280px. Checks covered keyboard focus, delegate assignment after a clash, hold changes, release, reload, unauthorized access, a historical receipt and a new scheduled SGD reservation visible in My Okim. |
| Existing overseas regressions | 34 pure tests, 5 disposable database regressions and 9 real payment-action scenarios passed. The payment-action suite recorded 47 synthetic instructor calls and zero attempted sends. |
| Build and source validation | ESLint, TypeScript, the production build and the working-tree whitespace check passed. The build ran in an isolated app copy. |
| Fixture audit | The dedicated Tioman database finished with one Iris instructor and zero rows in every other public table, including enquiries, bookings, participants, payments, points, sessions and verification tokens. |

The sales-mode migration was rehearsed on an empty catalog, six proven historical/catalog identities, two ordinary trips reusing the old numeric IDs, and an ambiguous trip before and after supplying a reviewed classification. All original trip columns retained their fingerprints. The forced failure permitted a clean retry. In the browser environment both SQL drivers attest the same local database. A transaction probe checks its backend and transaction ID and proves a forced rollback before creating browser fixtures. Test emails were suppressed. Shared-service suites and customer production traffic were outside this local run.

## Reproducing the local checks

Use a disposable PostgreSQL 17 cluster bound to loopback. The committed tests attest the host, port, role, exact database name and baseline payment schema before using a connection. No hosted URL is needed. The Playwright runner creates a temporary Next app copy, checks the app's database identity as well as the fixture connection, suppresses mail and inserts synthetic sessions. Do not point the shared port-3100 browser configuration at these fixtures.

To reconstruct the pre-feature baseline in a **new, empty** `okim_tioman_rehearsal` database on that cluster, run from the repository root. These commands generate SQL from the historical schema that includes staged payments. Use a fresh temporary directory so the schema loader can resolve the project's installed Drizzle dependencies.

```sh
tioman_scratch=$(mktemp -d)
ln -s "$PWD/node_modules" "$tioman_scratch/node_modules"
git show 18b555d:src/db/schema.ts > "$tioman_scratch/overseas-baseline.ts"
./node_modules/.bin/drizzle-kit export --dialect postgresql --schema "$tioman_scratch/overseas-baseline.ts" > "$tioman_scratch/baseline.sql"
psql -X -h 127.0.0.1 -p 55433 -U okim_payment_test -d okim_tioman_rehearsal -v ON_ERROR_STOP=1 -1 -f "$tioman_scratch/baseline.sql"
psql -X -h 127.0.0.1 -p 55433 -U okim_payment_test -d okim_tioman_rehearsal -v ON_ERROR_STOP=1 -f src/db/migrations/20261203_tioman_booking.sql
psql -X -h 127.0.0.1 -p 55433 -U okim_payment_test -d okim_tioman_rehearsal -v ON_ERROR_STOP=1 -f src/db/migrations/20261204_tioman_trip_sales_mode.sql
```

The two migrations above reproduce the historical Plan 1 schema. For the current branch, also install the finance, rewards and overseas guest migrations in the [current local rehearsal order](../../README.md#overseas-guest-rehearsal) before running the database and browser suites. Run each once on its own because some assertions compare whole fixture-table counts.

```sh
./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/tioman-*.cjs
TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs
```

The historical overseas tests use their own disposable database targets and the guards in their configurations. The three commands were `playwright test -c playwright.payment-unit.config.mjs`, `playwright test -c playwright.payment-regressions.config.mjs` and `tsx --test tests/financial-workflow-db/record-payment.cjs`, using the repository’s installed binaries.

These are local rehearsal instructions. Existing databases with participant, payment, policy, receipt or points history must retain those records. A separate inventory review and migration authorization apply to a hosted target.
