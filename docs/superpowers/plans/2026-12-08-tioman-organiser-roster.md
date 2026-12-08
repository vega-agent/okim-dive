# Tioman organiser roster implementation plan

**Goal** Give each organiser one private roster for the places Iris has already allocated.

**Architecture** Keep the existing party as the financial hold. Associate additional holds from the same organiser with a common roster, so the fourth unpaid place can be released separately from three paid places. Store unnamed places separately until the first valid submission converts them into participants in one transaction.

**Stack** Next.js, TypeScript, Drizzle and PostgreSQL. [Approved design](../specs/2026-12-08-tioman-organiser-roster-design.md)

## Global constraints

Work locally on main. Use the guarded disposable database, suppressed email and an isolated browser port. Keep port 3100 free. Hosted changes, real email and release operations require separate approval.

## Review focus

Exercise two organisers in one class, a race for the last place, a stale browser tab after replacement, a financial history before an extra hold, and a material change of date or shop.

## Task 1. Reserve and manage places

- [x] Add the additive roster migration alongside the Tioman migrations and map it in the database layer. A common roster owns an active link version and one or more existing party holds. Each pending place carries the agreed fee, deposit and optional prefill.
- [x] Extend the manual booking action to accept organiser entry. Reuse the calendar lock and capacity checks. Count pending plus active named places in the portal and server. Add Iris actions for link rotation, growth, release and correction with stale-write checks.
- [x] Prove two plus three fills five, concurrent allocations cannot exceed capacity and a fourth-place release preserves three paid bookings.

## Task 2. Submit the roster

- [x] Add a private organiser route and transaction in the roster module. Derive the group from the active credential. Return only the party’s own data. Reject incomplete and duplicate addresses and stale submissions. Preserve financial participant IDs and handle identical retries.
- [x] Use one language at a time, keep credentials out of request URLs sent to the server, disable shared caching and send no referrer. Exercise replacement, release, overdue holds and successful replay.

## Task 3. Connect Iris’s booking form

- [x] Extend the existing booking form and portal data reader with optional prefill, private sharing, separate holds, group growth and submitted-name corrections. Preserve direct entry and enquiry conversion.
- [x] Check the normal portal and organiser journeys in English and Simplified Chinese on desktop and mobile. Verify local migration on historical data, typecheck, lint, build and run the guarded booking regressions. Record actual results and any remaining limits in project status.

## Local verification, 8 December 2026

The isolated production build, TypeScript, lint and whitespace checks passed. The run passed 67 guarded database checks, 51 payment unit tests and 17 Chromium journeys. Organiser entry, manual booking and payment screens ran in English and Simplified Chinese at 390 and 1280 px. The browser harness suppressed email.

The final migration was applied and rolled back against both an empty baseline and a fixture with payment history. All 43 original tables retained their previous contents. The migrated rehearsal ended with 45 tables and only the original instructor row. PostgreSQL stopped cleanly. The [migration](../../../src/db/migrations/20261208_tioman_organiser_rosters.sql) has SHA-256 `a9a375f79fddc2ea74a5de4623e1a5b3af93f9fb39091abc4ac23be9ae836d94`.

Independent review identified five issues that were corrected and rechecked. The organiser sees each place’s own fee and deposit in allocation order. A conflicting second submission tells the organiser that Iris already has the roster. Contact corrections work for zero-point or issued awards. New organiser allocations close after attendance is recorded. Reopening a released linked hold through a late payment requires Iris.

## Hosted migration, 8 December 2026

The owner approved this migration for the Iris pilot database and separately authorised the commit, GitHub push and protected Preview deployment. The SQL file matched the rehearsed SHA-256 above. On Neon project `OkimDive`, branch `production` (`br-gentle-rain-ao3qaivu`), database `neondb`, the pre-write check found the prior claim migration present and both new tables and the roster column absent. The pre-write time was 13:45:15.643 UTC at WAL LSN `0/56A5238`.

The seven migration statements committed in one transaction. A separate read verified both tables empty, zero linked parties, valid constraints and ready indexes, and the allocation-order sequence. No hosted fixtures were created.
