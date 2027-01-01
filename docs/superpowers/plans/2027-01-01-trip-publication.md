# Trip publication implementation plan

> Use Superpowers subagent-driven development, one task at a time. Track each step below.

**Goal** — [Automatically withdraw cancelled and completed trips](../specs/2027-01-01-trip-publication-design.md) and protect live scheduled departures from incomplete or stale edits.

**Architecture** — Share one public visibility predicate across the existing Next.js routes and their metadata. Keep lifecycle writes and edit validation inside the existing PostgreSQL transactions. Use Drizzle, server actions, bilingual client components and the isolated Playwright harness.

## Global constraints

- Preserve feature/mobile-first at 16bf32d and all existing edits, including findings 13–15. Keep the earlier preview on 3100 untouched. No Git writes, shared suite, real mail, hosted calls, migrations, schema changes or deployment.
- One runner at a time. Use only TIOMAN_REHEARSAL=migrated on loopback 55433 with suppressed sends and isolated builds. Record fixture IDs and verify cleanup against all 45 table fingerprints and 11 triggers even after failed tests.
- Only whole-trip cancellation and completion auto-withdraw. Full stays visible for waitlists, departed stays visible with booking closed, Tioman remains on request. Preserve member and instructor access to existing history and eligible documents. Check English and Simplified Chinese at 390 and 1280 px.

## Review focus

1. An already published terminal row must disappear without data repair.
2. A shared checkout URL and invitation must remain useful after withdrawal.
3. A failed closure or one diver leaving must not remove a trip.
4. An incomplete bilingual save must not replace a live offer, including a full departure.
5. Two editors beginning from the same revision must never silently overwrite each other.

### Task 1 — Withdraw the trip and handle public links

**Files** — src/lib/public-trip-filter.ts, trip-offer.ts, trip-actions.ts (lifecycle), seamless-actions.ts, registration-actions.ts and registration-verification.ts as needed. Use the existing routes under app/(site)/trips/[slug] and book/[tripSlug] with a shared localized unavailable view. Extend tests/tioman/public-catalogue.spec.mjs, public-metadata.spec.mjs and guarded tests in tests/financial-workflow-db and tests/tioman as needed.

- [x] Inspect public and member callers and capture the current rendered pages before editing. Reproduce continued public visibility on existing terminal rows and actual cancellation and completion in failing local tests.
- [x] Withdraw atomically on whole-trip completion and cancellation. Cover failed attempts, replay, older published terminal rows, draft privacy, attempts to change a completed trip to cancelled, individual booking changes and current booking and financial guards.
- [x] Use a consistent visibility rule for lists, direct URLs, metadata, Contact and registration returns. Preserve unknown slug privacy. Give withdrawn trip and booking links a useful localized way back to current trips. Test fresh metadata, absence of identifying detail, no booking, enquiry or waitlist, unavailable invitations, ordinary full and departed behaviour, and on-demand enquiries.
- [x] Prove private history and eligible receipt or invoice access survive. Verify English and Chinese, desktop and phone, actual protected actions, screenshots, cleanup, lint and TypeScript. Record the test evidence.

### Task 2 — Protect published settings and bilingual content

**Files** — src/lib/trip-actions.ts, trip-display.ts or related helper, src/components/trip-settings-editor.tsx, trip-content-editor.tsx, portal-trips.tsx and related portal code as needed. Add guarded tests under tests/financial-workflow-db and tests/tioman. Update directly affected callers and fixtures, preserving Task 1.

- [x] Inspect editor rendering and reproduce an incomplete live language save and stale settings, content and launch saves. Include a real two-writer case, omitted revision and timestamp reuse.
- [x] Under the trip lock validate the resulting live scheduled trip with the existing publication checks before any write. Protect settings, content and launch revisions and admin actions on terminal records. Keep drafts editable, manual withdrawal possible, calendar conflicts enforced and on-demand rules intact. Verify rollback and unchanged audit, pricing and deposits on rejection.
- [x] Show useful localized validation and refresh guidance. Keep legitimate edits usable and retain unsaved input on rejection where possible. Remove impossible actions on terminal trips without blocking inspection, duplicate-as-draft, messages or documents.
- [x] Test two editors, rejected removal in either language, valid save, stale retry with current revision, completed and cancelled restrictions, full and draft trips, legitimate instructor access and Tioman. Update directly affected regression fixtures to submit real revisions. Run focused checks, inspect screenshots and record cleanup.

## Closing checks

Run scoped migrated database and browser regressions in sequence. Validate lint, TypeScript, payment units, production build outside the worktree, bilingual screens, original preview, links, whitespace and fixture cleanup. Update the local repair record, status, setup and product decisions. Retain all changes uncommitted.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
unset RESEND_API_KEY
export OKIM_DISABLE_EMAILS=1 NEXT_TELEMETRY_DISABLED=1
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 --test-skip-pattern='migration preserves' tests/financial-workflow-db/{guest-member-recovery,portal-permissions,diver-directory,manual-points-actions,manual-points-accounting,booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal,tioman-reward-identity,tioman-claim-invitations,tioman-calendar,trip-withdrawal,trip-publication}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs public-catalogue.spec.mjs public-metadata.spec.mjs public-booking.spec.ts calendar.spec.mjs registration-invitations.spec.ts guest-member-recovery.spec.ts portal-permissions.spec.ts harness.spec.mjs trip-withdrawal.spec.mjs trip-publication.spec.mjs
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### 1 January 2027 evidence

**Before the repair.** Cancelled detail and checkout links returned HTTP 200 and the checkout offered an enquiry. Both terminal actions left publication enabled. A second editor could wait for a row lock and then overwrite the first change. A save could remove required details from an open or full departure.

**After the repair.** The migrated database run passed 320 checks across 32 files, including 14 withdrawal checks and 18 editor checks. The withdrawal fixture was `withdraw-f59b854f-5da7-4de0-b9d8-ea9d5538b437` and the editor prefix was `publication-a0a0f527-5680-4602-af1f-b3acd956a5f1`. A waiting writer now receives a stale result. A fresh retry succeeds. Tests cover unchanged deposits and audit on rejection, missing revisions, a repeated timestamp, same-day trips, incomplete translations, private drafts, duplication and historic published records.

**Compatibility.** All 64 unit tests passed. Two additional editor cases from the M5 lifecycle and multi-deposit suites passed in a temporary copy with the migrated adapter. These used `trip-test-d3ddbf4b-0fbb-4e6b-94f7-302267aaf84b` and `schedule-test-d56f0b27-d339-4032-90bf-5d411d6077af`. The original suites point to a different database and were excluded. No migration replay or shared-service suite.

**Content review.** Codex reviewed English and Simplified Chinese screens at 390 and 1280 px. The unavailable page preserves privacy, keeps the current trip link in view and gives no reason for withdrawal. The settings dialog distinguishes hiding a listing from ending the trip. A second review fixed the reversed-date warning and Chinese field names when editing English. Rejected edits remain visible for correction. Copy any edits before reloading a stale form or switching the editing language.

**Publication from Settings.** The first review of the combined changes found that an unsaved price could be lost when publishing the previous version. The editor now blocks publication until changes are saved or reverted. **Unpublish** and **Back to draft** warn before discarding changes. Tests include manual edits, adding or removing deposits and a local translation stub. The withdrawal test compares the same positive award before and after closure at a non-default rate in a rolled-back transaction.

**Slow connection.** With six scripts paused, the server-rendered form initially accepted a change from 4 May to 7 May before the editor started tracking changes. A synthetic trip went public with 4 May. The form now waits for the saved values before accepting input. The phone checks delay scripts in both languages and confirm the return date cannot be edited early. A later change to 7 May disables publication until saved or reverted. The isolated confirmation used `early-803ffd5e-8c54-41bb-b616-f580bc685004`.

**Final browser run.** Isolated Chromium run `5cd88457-3057-4de6-a2da-f26fd8477dc4` passed 45 cases from the listed files and two temporary English interface scans of Portal and My Okim. No retries or skipped cases. Fixtures included `publication-52c1e0f0-316c-4b91-81b2-fcf37b643c09` and `withdraw-e1452d93-b052-428a-9941-b7735b975743`. Checked signed-in instructor actions, private documents, anonymous rejection, old and unknown URLs, current metadata, sign-in returns, guest recovery and publication safeguards. Local negative tests intentionally trigger denied access, email cooldown and catalogue failure. No real messages were sent.

**Cleanup and limits.** All 45 table fingerprints matched the baseline and 11 triggers were active on the migrated rehearsal. The earlier preview on 3100 stayed in place. Lint, TypeScript, whitespace checks and a separate credential-free production build passed. The existing Browserslist age advisory remains. Actual phone use, hosted release verification and cached WhatsApp previews remain outside local testing.
