# Scheduled booking departure dates

> Use Superpowers subagent-driven development. Work one task at a time and track each step.

**Goal** — Keep the [agreed departure](../specs/2027-01-01-booking-departure-design.md) visible through review, successful booking and member acknowledgement.

**Architecture** — Share one calendar representation across the Next.js page, the TypeScript reservation transaction, the React summary and email formatting. Save the accepted identity in existing PostgreSQL audit metadata with Drizzle. Keep the current approval, booking and retry mechanisms.

## Global constraints

- Preserve all 155 pending paths, feature/mobile-first at 16bf32d and port 3100. No staging, commits, hosted access, mail, schema changes or migrations.
- Use only TIOMAN_REHEARSAL=migrated, loopback 55433, suppressed mail, one runner. Record identifiers and clean up on every exit. Check all 45 table fingerprints and 11 triggers before and after. Use the approved checkout layout, content rules and language switching.

### Task 1 — Keep the agreed offer through acknowledgement

**Files** — src/lib/booking-reservation.ts, booking-actions.ts, emails.ts, trip-display.ts or a small shared calendar helper, tests/payment-unit/booking-notifications.spec.ts, tests/financial-workflow-db/booking-privacy.cjs or a focused adjacent suite.

- [x] Add failing tests for localized single and multi-day ranges, month and year boundaries, departure-zone conversion, a changed date and title, repeat submission after an edit, and both email audiences. Use the existing payment-unit and migrated booking-privacy fixtures. Capture the expected failures.
- [x] Expose a small typed helper for the authoritative departure and date formatting. Reuse existing calendar conventions. Reject stale offers including renamed titles. Record the accepted title and local dates with booking_policy_accepted and return them on creation and on an exact retry. Preserve historical retries without fabricating data. Avoid raw display overrides, client-supplied dates, new database columns and post-commit trip rereads for member email.
- [x] Use this result for the current verified member acknowledgement. Preserve the neutral guest message in both languages. Run focused unit, database, TypeScript and cleanup checks. Report the exact interface for Task 2.

### Task 2 — Show the actual dates at review and on success

**Files** — app/(site)/book/[tripSlug]/page.tsx, src/components/booking-wizard.tsx, associated checkout styles only if needed and tests/tioman/booking-feedback.spec.ts or a dedicated adjacent test. Read the Task 1 report for the contract.

- [x] Inspect rendered baseline and reproduce missing dates in isolated production-mode Chromium. Exercise direct links, a renamed or rescheduled departure, same-name trips with different dates, guest and member, the last seat and locale changes. Include English and Simplified Chinese at 390 and 1280 px and a 320 px layout check.
- [x] Pass the server offer to the wizard. Add a localized travel dates row in review and the successful summary using the accepted result, separate from payment dates. Keep title and confirmation consistent if props change. Clear stale consent when the offer changes, preserve safe fields and allow review again. Retain focus, fixed navigation clearance, sign-in, policy handling and all existing safeguards.
- [x] Verify both languages, blocked stale submission, updated offer with fresh acceptance and actual confirmation. Record screenshots and IDs, inspect desktop and phone, verify zero residuals and report checks.

## Closing checks

Run payment units, migrated booking and identity database regressions, and scoped browser journeys serially. Check lint, TypeScript, build in an isolated directory, whitespace, the original preview process, data cleanup and worktree preservation. Record the results in this plan, the release status and the launch report.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/{booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,overseas-corrections,overseas-payment-guard,overseas-guest-claims,tioman-portal,payment-history,portal-permissions}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs booking-feedback.spec.ts member-identity.spec.ts history-draft.spec.mjs public-booking.spec.ts overseas-guest.spec.ts
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### Local evidence, 1 January 2027

The original 390 px English and 1280 px Chinese confirmation screens showed deposit deadlines without the travel dates. Server tests also reproduced a booking after the title had changed, and the booking response had no departure to use on a retry. Both localized titles and the scheduled local dates now participate in the server's offer check. Existing acceptance events without a usable departure keep their old information. Later postponements still require the existing decision process.

**Review fixes.** The member email used a customer address read after the booking committed. A simulated sender received all 11 mismatches in the failing test. The fixed check stopped all 11 before sending and flagged the acknowledgement for follow-up. A valid match still went to the correct normalized address. The guest message was unchanged in both languages. Eight offline HTML renders compared phone and desktop output before and after in both languages. No inbox was contacted.

**Integrated run.** 139 database checks, 60 payment unit tests and 44 browser journeys passed. The browser count includes two isolated English interface scans using the M6 text checks for the portal and My Okim. The service-backed setup was excluded. The database fixtures included `privacy-c5e9a3e7-0de9-411a-bcff-77bd69ac4f26` and `enquiry-06bb3d28-607c-47ef-9ace-2b4475c0fe9f`. Browser run `db359cc2-6633-4db5-ac94-aaf9a21a9ce3` recorded 43 fixture annotations. Cases include English and Simplified Chinese at 320, 390 and 1280 px, a last seat and a lost response followed by a rename. Before and after fingerprints matched for all 45 tables, with 11 required triggers active. The older multi-deposit fixture received a syntax check only.

**Repeated changes.** Review found that a date or title changed and immediately restored could leave the checkout disabled. The added test reproduced the block. A fresh server render now releases it even if the offer is identical. Two successive changes preserved the draft, cleared declarations and consent each time and produced a single reservation. The focused rerun passed all 11 offer and policy cases. The desktop keyboard test passed again after a final spacing adjustment (`feedback-cc68b28c-5e50-415a-8749-32acffd58fbb`). The same database and trigger checks passed again. Lint, TypeScript, whitespace checks and a temporary production build passed. The existing Browserslist data age advisory remains. Port 3100 kept its original process.

**Public availability.** A final review found that a legacy scheduled departure could appear open with a missing or reversed end date. Both cases failed before the repair. Four focused checks passed after the public list adopted checkout's date check, including normal capacity, the local departure cutoff and on-demand trips. Independent review accepted the repair.
