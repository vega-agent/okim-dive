# Trip waitlist implementation plan

> Use Superpowers subagent-driven development, one task at a time.

**Goal** — [Protect reopened seats for waiting divers](../specs/2027-01-01-trip-waitlist-design.md) for 72 hours each, starting when the seat opens.

**Architecture** — Server-side Next.js and Drizzle transactions. Derive turns from trip events and time. Keep checkout, booking and payment state authoritative. Share the same resolver across inventory, instructor views and writes. Use existing enquiries and durable audit events without sensitive fields or a schema change.

## Global constraints

- Preserve feature/mobile-first at 16bf32d and all existing edits, including 13–16. Keep the original preview on 3100 untouched. No git writes, shared suite, real mail, hosted calls, schema changes, migrations or deployment. Do not touch .next or run a normal build.
- Only TIOMAN_REHEARSAL=migrated on loopback 55433, isolated builds and suppressed sends. One runner. Record fixture IDs and compare 45 table fingerprints and 11 active triggers before and after every run, even failures.
- Preserve ordinary enquiries and Tioman, shared portal access, consent, publication and payment rules. Listed instructors manage waitlists. No automated messages. Follow repository design and content guidance. Use EN and Simplified Chinese at 390 and 1280 px.

## Review focus

1. FIFO, simultaneous seats, 72-hour boundaries independent of visits, declines and completed bookings.
2. No overselling, contact leaks, stale-link reuse or reassignment by acknowledgement.
3. Existing launch, withdrawal, payment and guest/member rules survive.
4. Iris can find and act on each waiting diver without confusing a contact with an outcome.

### Task 1 — Protect inventory and validate priority under lock

**Files** — src/lib/trip-waitlist*.ts, trip-offer.ts, booking-reservation.ts, booking-lifecycle.ts, trip-actions.ts, seamless-actions.ts, portal-actions.ts as needed and tests/financial-workflow-db/trip-waitlist.cjs.

- [x] Write and run failing tests for protected openings, ordered timed rollover and unauthorized booking using synthetic fixtures.
- [x] Implement reusable timed FIFO allocation across openings and vacancies, including cancellations, capacity changes, publication, multiple seats, active-only deduplication, decline and completion. Respect terminal states. Preserve historical handled enquiries as history. Use existing audit events or equivalent durable records, no personal data or secrets in metadata.
- [x] Integrate public inventory and atomic reservation checks including idempotency. Provide server APIs for instructor lists, contact/decline and private invitation validation, bound to the trip, turn and matching email. Protect from generic Mark handled. No automatic sends.
- [x] Verify with guarded database tests covering contention, stale turns, day boundaries, cancellations and existing publication/consent regressions. Report the API for the next two tasks.

### Task 2 — Use the existing checkout for a private turn

**Files** — app/(site)/book/[tripSlug]/page.tsx, src/lib/booking-actions.ts, related booking and trip detail client components and tests/tioman/waitlist-booking.spec.mjs or equivalent.

- [x] Start with a failing browser rehearsal of a private booking on protected inventory. Inspect pre-change rendering.
- [x] Accept the private link without exposing a secret in request URLs or leaking contacts. Enforce the server check for both guest and signed-in booking. Support normal sign-in return where applicable, replay, clear deadline in Malaysia time and stale-link recovery.
- [x] Explain the full-trip priority rule in both languages. Keep ordinary public checkout and unreserved inventory available.
- [x] Verify guarded browser journeys on mobile and desktop in both languages, including wrong email, valid booking and expired or stale links.

### Task 3 — Let instructors follow the queue through resolution

**Files** — app/(site)/portal/page.tsx, src/components/portal-view.tsx, portal-trips.tsx and related portal components, tests/tioman/waitlist-portal.spec.mjs or equivalent.

- [x] Reproduce lost acknowledged interest and write a failing browser test for the new workflow.
- [x] Keep waiting divers in order on the relevant trip, with clear action counts. Show contact details and deadline, share only the current private link, log contact without resetting the timer, and move on when declined. Keep prior handled, booked, expired and declined outcomes retrievable. No automatic sends.
- [x] Test the full operator workflow including a reopened seat, follow-up, next diver and ordinary enquiries. Inspect rendered English and Simplified Chinese at 390 and 1280 px.

## Closing checks

- [x] Run combined local database and browser regressions plus unit checks, type checking, lint, build and diff hygiene. Expected: all selected checks pass, fixture fingerprints match, preview preserved.
- [x] Reconcile README, project status, product decisions and launch report with rehearsal evidence and limits. Expected: no live release claim.
- [x] Obtain independent review of the complete finding 17 change. Keep the uncommitted workspace and local evidence.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 --test-skip-pattern='migration preserves' tests/financial-workflow-db/{guest-member-recovery,portal-permissions,diver-directory,manual-points-actions,manual-points-accounting,booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal,tioman-reward-identity,tioman-claim-invitations,tioman-calendar,trip-withdrawal,trip-publication,trip-waitlist}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs public-catalogue.spec.mjs public-metadata.spec.mjs public-booking.spec.ts calendar.spec.mjs registration-invitations.spec.ts guest-member-recovery.spec.ts portal-permissions.spec.ts harness.spec.mjs trip-withdrawal.spec.mjs trip-publication.spec.mjs waitlist-booking.spec.mjs waitlist-portal.spec.mjs
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### 1 January 2027 evidence

- Before the change, four isolated cases reproduced the lost contact on a reopened trip. A stale checkout could take the seat. Repeated submissions added duplicate requests.
- The combined run passed 348 selected database checks, 64 unit checks and 69 Chromium cases. The browser count includes 67 from the listed files and two additional temporary English-language scans of Portal and My Okim. No failures, skips or flaky retries in those runs. The migration replay case was excluded by design.
- The 22 new browser journeys include two trips with competing copy requests, blocked clipboard access, an idle portal passing a deadline, sign-in in a second tab and retry after a lost booking response. A real cancellation, decline and copied link led to a new guest booking in all four combinations of English and Simplified Chinese at 390 and 1280 px. Minimum measured contrast for the new instructions exceeded 4.5 to 1. Confirm sharing in Safari and sticky navigation with Iris on her phone.
- Independent review found three issues with older records and changes in availability. Reopening after the original sales cutoff now issues a fresh link. Earlier public vacancies stay public, and a cancelling diver with an older request cannot receive the same seat back. All ten additional clock and inventory cases passed after the corrections.
- Lint, TypeScript, an isolated production build without environment files and whitespace checks passed. The build reported the existing Browserslist data age warning.
- Synthetic fixture identifiers are in the local run logs. The database root was `wait-aa654aaf-13eb-4429-b764-ebe29956b752` and the combined browser run was `552bc9e0-9b7d-4e31-ac99-08452b1f4ea1`. All 45 table fingerprints matched and 11 triggers were active after cleanup on migrated loopback 55433.
- Port 3100 kept its earlier build. No real sends, hosted changes, commits or release. Check the configured link origin before sharing on a hosted build.
