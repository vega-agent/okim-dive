# Tioman booking and instructor availability implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Iris can turn an enquiry into a dated, private course or fun-dive booking with a confirmed instructor and shop, including when Iris herself is overseas.

**Architecture:** Store the activity once and link booking parties and individual participants to it. Keep Tioman bookings outside the scheduled departure reservation tables. Both booking paths consult one transactionally protected instructor availability check.

**Tech Stack:** Next.js 14 App Router, TypeScript, Drizzle, PostgreSQL, Auth.js and Playwright.

**Spec:** [Agreed workflow and code audit](../../plans/TIOMAN-WORKFLOW-AUDIT.md). Implement first. [Plan 2](2026-12-03-tioman-2-payments.md) consumes the identifiers, quotes and locking contract below.

Local implementation and verification completed on 4 December 2026. [Results, migration order and Plan 2 handoff](../../reports/TIOMAN-PLAN-1-LOCAL.md).

## Global Constraints

- Start with `git status --short --branch`, [STATUS](../../STATUS.md), AGENTS.md and CLAUDE.md. Preserve ongoing work and ownership notes. Read the vibe, content checklist, brand guide, design system §§13–14 and PRD before public or portal edits. Inspect the current rendered journey before editing.
- All Tioman activities are on demand. Enquiries require no account. Iris alone operates the portal. Dates include both endpoints and have day precision. Shop and instructor confirmations are human decisions.
- Each task runs red → green → review. Make a scoped commit per passing task when committing is in scope. Review the staged diff first in this shared tree.
- Use isolated local PostgreSQL and a separate app build for verification. No shared preview rebuild, live sends, hosted writes or full shared-service suite. Changes to existing accepted policy versions are outside these plans.

## Review Focus

1. Two conversions or simultaneous requests for the same instructor (tasks 1–2).
2. Closed sales, rescheduling and inclusive departure/return days (task 2).
3. Merging two parties into a private or full class (task 3).
4. An overdue hold, a released party and a late transfer (tasks 2–3, money in plan 2).
5. A public sample or old booking URL still offering scheduled Tioman checkout (task 4).

## Task 1 — Establish a booking record and a disposable test target

**Files:** Extend `src/db/schema.ts`. Create `src/db/migrations/20261203_tioman_booking.sql`, `src/lib/tioman-bookings.ts`, `tests/support/tioman-local.cjs` and `tests/financial-workflow-db/tioman-booking.cjs`. Create `playwright.tioman.config.mjs` and `tests/support/tioman-browser.mjs` for the real browser journeys.

**Interfaces:** Activity kinds `open_water | advanced_open_water | refresher | fun_dive | other_course`. Use opaque IDs. One activity has an assigned instructor ID, shop, date range and confirmations. One party has one activity, optional unique source enquiry, organiser contact, intake channel, hold status/deadline and version. A party has named participants, each with a stable ID, optional individual email, quoted price and deposit in MYR minor units. The actual payer is recorded per transfer in plan 2. Several parties can share one activity.

- [x] Write the database test first. On a fixture with pre-existing overseas bookings and an enquiry, assert `participants.length === 3`, one activity, one party, no customer accounts created, and identical pre/post overseas rows. Attempt a duplicate conversion and a participant linked to the wrong party. Assert the database prevents duplicates and invalid references.
- [x] Run `./node_modules/.bin/tsx --test tests/financial-workflow-db/tioman-booking.cjs`. First observe the missing schema failure on the correct target. Adapt the loopback TCP adapter and real database identity assertion in `tests/financial-workflow-db/record-payment.cjs` to a dedicated disposable database `okim_tioman_rehearsal` on 127.0.0.1:55433 with role `okim_payment_test`. Use separate connections for concurrency and prefix-scoped cleanup. Disable mail in the test process.
- [x] Apply additive, transactional SQL against that target only. Start from the current full schema including the payment migration. Use a stable instructor table with a single Iris identity and reusable delegate IDs, a unique source-enquiry FK, date/amount checks, quote currency, per-activity agreed course tier snapshots, party and participant FKs, and a unique mutation key with request fingerprint for retries. Keep units explicit in the schema. Capture who confirmed each commitment, when, and whether the shop actually granted a hold.
- [x] Rehearse on empty and populated baselines, including forced rollback. Run the test green. Audit row counts, FK integrity and finance/policy/points fingerprints before and after. Prove the runtime can still serve existing overseas bookings with empty Tioman tables.

- [x] Build the harness so one command starts an isolated app copy (separate build output and free loopback port), a test-only DB adapter for both HTTP-style reads and transactional writes backed by the verified local TCP DB, and local Auth.js sessions inserted for synthetic users. Use explicit loopback auth/base URLs, no inherited hosted URLs, no mail transport, one worker and zero retries. Ensure **the app process and fixture process both** attest the same database/role/port; abort before writes on mismatch. Do not reuse the shared port-3100 fixture helper. Exercise real Next routes, server actions and receipts.

## Task 2 — Protect instructor dates in both directions

**Files:** Create `src/lib/instructor-availability.ts`. Modify `src/lib/tioman-bookings.ts`, `src/lib/trip-actions.ts` (launch, date change, cancellation) and `src/lib/seamless-actions.ts` (trip closure where relevant). Extend the booking DB spec.

**Interface:** `checkInstructorDates(tx, {instructorId, startDay, endDay, excludeActivityId?, excludeTripId?})` returns conflicting commitments. All writers take the same transaction-level advisory calendar lock **before** reading availability or locking individual trip/activity rows. One global lock is adequate for Iris’s volume. The query runs again inside the save transaction. Return a structured conflict to Iris.

- [x] Red tests: an Iris overseas departure 10–14 June conflicts with an 8–11 June course and a 14 June fun dive, allows 15 June and allows a confirmed delegate. Reverse the order and try overseas publication and date edits. Test a full or sales-closed departure, a draft, actual cancellation, self-edit, timezone boundary and another booking assigned to that delegate. Use two physical DB connections and assert at most one conflicting commitment commits.
- [x] Run the task 1 DB command. Implement against live scheduled-trip facts and Tioman assignments. Calendar days for a departure follow its configured timezone. Open/full/departed operational trips occupy Iris even with zero bookings or closed sales. Exclude drafts, on-request catalog entries, finished/cancelled trips and explicitly identified synthetic review inventory. Closing sales alone does not free dates. Preserve existing postponement decisions, payments and capacity. A conflicting save rolls back in full.
- [x] Require Iris to confirm shop and named instructor before requesting payment. Track an actual shop hold separately from a quote without guaranteed space. Check availability again before securing an unheld booking on receipt. An expired deadline flags a party for Iris; explicit release or extension controls the hold. Releasing one party never frees a class still held by another party. Reassignment checks the new instructor in the same transaction.
- [x] Rerun DB tests. Audit the two concurrent results, the unchanged losing record and a successful retry with a delegate. Include an existing trip whose sales closed after launch.

## Task 3 — Convert an enquiry or create a direct booking in the portal

**Files:** Extend `app/(site)/portal/page.tsx`, `src/components/portal-view.tsx`. Create `src/components/tioman-booking-form.tsx` and `src/lib/tioman-booking-actions.ts`. Use `requireInstructor` in `src/lib/portal-actions.ts`. Extend the booking DB spec and create `tests/tioman/booking.spec.ts`.

**Interfaces:** `saveTiomanBooking(form: FormData)` returns a saved activity/party ID, a field error, a date conflict or a stale revision. Inputs cover source enquiry or direct channel, organiser, participant names, optional emails, activity selection, assignment, shop confirmations, price/deposit and deadline. Submit the mutation key and expected revision on edits. `changeTiomanHold(form: FormData)` extends/releases a party. Include an explicit join-existing-class action.

- [x] Red tests: website conversion twice returns one booking, a changed payload with the same key fails, WhatsApp booking needs no enquiry, unknown emails create no accounts, anonymous and diver calls cannot mutate. Joining another party requires Iris’s choice, confirmed extra space and consent for a previously private group. Matching dates alone never merge records. Retain handled and converted enquiries for tracing.
- [x] Run the DB command. Implement atomic actions and audit records. Separate estimated enquiry dates from agreed dates. Pull email, WhatsApp, exact course, dates, group size and message into the enquiry row; only send necessary contact details to the instructor UI. Reuse the portal action/dialog patterns. Offer one New Tioman booking entry point for WhatsApp, returning divers and walk-ins. Show price per participant, default deposits from the agreed rules and whether space is held or subject to reconfirmation. Plan 2 takes over receipt and confirmed-payment state.
- [x] Test actual portal submission on desktop and mobile in English and Simplified Chinese. Keyboard users can reach the conflict message, change instructor and save. Confirm the database IDs and audit entry after reload. Verify no email sends.

## Task 4 — Public enquiry routes, historical inventory and browser harness

**Files:** Modify `app/(site)/courses/page.tsx`, `app/(site)/contact/page.tsx`, `src/components/contact-form.tsx`, `src/components/trips-grid.tsx`, `src/components/trip-detail.tsx`, `src/lib/translations.ts`, `src/lib/trips.ts`, `src/lib/trip-offer.ts`, `src/lib/booking-reservation.ts` and `scripts/seed-trips.ts`. Check `src/lib/trip-actions.ts` at publish. Use the task 1 harness.

- [x] Red browser cases: each course and Tioman fun dive preselect the correct existing contact option; a generic enquiry still works. Legacy Tioman sample links cannot create a new scheduled booking, including a direct reservation action. Ordinary scheduled overseas checkout and historical sample receipts remain accessible to their authorized viewers.
- [x] Use the existing select values and translations. Identify the known historical demo by stable identity (TRP-004), retain the on-request catalog (TRP-001) and preserve old foreign keys. Identify sales mode explicitly in the trip model and seed (scheduled departure, on-demand listing, historical demo). Carry it through duplicate, publish, offer lookup and reservation. Reject a new scheduled launch for an identified Tioman site and direct Iris to the Tioman action. Use the existing site matcher in `src/lib/locations.ts` for known site aliases and require an explicit classification for ambiguous legacy records before changing them. Keep future Tioman creation in the Tioman path. Prevent re-seeding or republishing the fixed-date demo into the public checkout. Audit other actual Tioman identifiers before any proposed data change; Malaysia alone also includes scheduled destinations. Replace affected tests’ reliance on that public demo with a dedicated scheduled fixture. Inventory callers with `rg -n 'tioman-reef-weekend|TRP-004' app src scripts tests`.
- [x] Run `./node_modules/.bin/playwright test -c playwright.tioman.config.mjs booking.spec.ts`. Observe the public cases fail before the changes and pass afterward. Include the real reservation mutation as well as the CTA. Smoke-test a scheduled booking with an independently named fixture.
- [x] Audit all plan 1 cases, locale switching, CJK leakage, keyboard focus, 390px mobile and desktop. Run `npm run lint`, `./node_modules/.bin/tsc --noEmit`, `npm run build` in the isolated app and `git diff --check`. Record commands, results, before/after counts, rollback result and fixture cleanup in the implementation handoff. No shared test run is implied by a local pass.

**Executable example for the new DB spec** (operation names in the example are fixture helpers around the real server actions):

```js
const [a, b] = await Promise.all([saveIrisCourse(), publishOverlappingDeparture()])
assert.equal([a, b].filter(result => result.status === 'saved').length, 1)
assert.equal([a, b].filter(result => result.status === 'conflict').length, 1)
```

**Exit:** Iris can handle enquiries and manage dated, delegated Tioman bookings locally. Hand plan 2 the migrated schema, selected IDs, calendar helper, hold lifecycle, mutation results, quote snapshots and working local harness. This checkpoint is suitable for local review; customer financial use depends on plan 2.
