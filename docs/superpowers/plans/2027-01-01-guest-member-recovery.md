# Unpaid guest booking recovery

> Use Superpowers subagent-driven development. Work one task at a time and track each step.

**Goal** — Preserve a member's seat when they book as a guest and want to use points. Follow the [approved instructor decision](../specs/2027-01-01-guest-member-recovery-design.md).

**Architecture** — Use a booking-specific server preview and a guarded PostgreSQL update under the existing financial locks. Use existing Auth.js roles, Drizzle, Next.js server actions and the bilingual portal. Reuse normal member document access and points rules.

## Global constraints

- Preserve the dirty work on feature/mobile-first at 16bf32d, including finding 13. Keep port 3100 untouched. No Git writes, real emails, hosted work, deployment, migrations or new schema.
- Only isolated TIOMAN_REHEARSAL=migrated loopback 55433 with suppressed mail and one runner. Record synthetic identifiers, clean up after failures and verify 45 table fingerprints and 11 triggers. No shared-service tests.
- Any listed instructor can perform recovery. The member directory and registration invitations stay owner-only. No account lookup from the public page. A booking reference and a verified address alone are insufficient.

### Task 1 — Link a verified member to an unpaid booking

**Files** — src/lib/portal-actions.ts or focused server actions, src/lib/overseas-guest-identity.ts and related payment queries only as needed. Add tests/financial-workflow-db/guest-member-recovery.cjs.

- [x] Reproduce the missing recovery path with a real guarded last-seat reservation. Prove a signed-in member alone cannot claim it. Test a listed peer, owner, guest, ordinary account and revoked role. Fail first.
- [x] Implement a narrow preview of the matched account for a particular booking. Authorise on the server. Require explicit direct confirmation bound to that preview. Check a unique verified user and matching active customer, the same guest and verified account, original address and current revision. Return useful safe states. Never offer arbitrary account lookup.
- [x] Use consistent lock order for trip, account and booking. Apply the approved eligibility checks under lock. Keep historical payment records, seat count, booking reference, stages, invoice and declarations unchanged. Move the guest contact to protected audit history, set member identity and advance the financial revision with atomic audit. No email, automatic award, redemption or side effect on other bookings.
- [x] Test stale changes, ambiguity, duplicate seat, historical and concurrent payment or competing link, pending date decision, withdrawn, expired, completed, mismatched, unverified and merged identities, audit failure rollback and replay. Prove normal document ownership and separate redemption work afterwards. Run focused registration, guest claim, financial and type checks. Record cleanup and the UI interface.

### Task 2 — Guide divers and instructors through recovery

**Files** — src/components/portal-view.tsx and a focused dialog if needed, app/(site)/portal/page.tsx as needed, src/components/account-sign-in.tsx, booking-wizard.tsx, registration-invitation.tsx where applicable, scoped styles, tests/tioman/guest-member-recovery.spec.ts or related browser tests.

- [x] Inspect before screens. Reproduce the missing member guidance and recovery in isolated built Chromium. Use task 1's interface and run real listed peer and member sessions. Keep mail suppressed.
- [x] Explain how to use an invitation and when to sign in for points. Provide neutral, actionable sign-in feedback, preserve normal guest checkout and distinguish expired, used and full invitation recovery without revealing account status.
- [x] Give instructors a clear separate action from contact correction. Show the reserved place and the matched account, require an unticked direct check and warn about access to records. Keep the current booking visible after errors. Show the member state and normal redemption path after success. Preserve privacy, available roles, keyboard use and small screen reach.
- [x] Check both languages at 390 and 1280 px, the narrow screen, guest and member access, the final seat, unchanged reference, a blocked or stale link, and member-only documents. Record paired screenshots, IDs, outcomes and cleanup.

## Closing checks

Run focused database, unit and browser regressions serially. Check build, lint, TypeScript, local cleanup, 3100, original work and whitespace. Record evidence, limitations and remaining decisions in the current plans, launch report and status.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 --test-skip-pattern='migration preserves' tests/financial-workflow-db/{guest-member-recovery,portal-permissions,diver-directory,manual-points-actions,manual-points-accounting,booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs guest-member-recovery.spec.ts registration-invitations.spec.ts portal-permissions.spec.ts overseas-guest.spec.ts booking-feedback.spec.ts member-identity.spec.ts harness.spec.mjs payment-corrections.spec.ts public-catalogue.spec.mjs public-booking.spec.ts
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### 1 January 2027 evidence

**Before the repair.** A real last-seat reservation on the isolated application lacked the instructor recovery action. Signing in alone did not transfer the booking. The focused browser checks also reproduced missing advice on invitations and how to use points.

**Recovery.** The first server run passed 42 focused checks within 152 database checks. The tests used a listed peer and owner, guests, revoked access, expired and changed bookings, duplicate seats and ambiguous accounts. In three concurrent transactions, two link attempts by the same listed instructor and the first payment produced one winner. An audit collision rolled back the update. A separate test redeemed eligible points only after linking. Fixture roots included `p14-4c9d683f-ae49-4ead-9f84-707cda4c8e4b`.

**Test scope correction.** An existing registration regression executed migration SQL inside a temporary test schema. This exceeded the intended test scope. The transaction rolled back and the schema removal check passed. No application schema migration was applied. The command above excludes that test. All 45 local table fingerprints matched the baseline and 11 required triggers were enabled.

**First integration.** The database command passed 266 checks including recovery fixture `p14-7d3329a1-379b-4169-909d-60681f35f622`. The payment unit command passed 64 checks. Ten focused browser cases and six additional copy checks passed in English and Simplified Chinese. The instructor could compare names, decline or confirm access, and return to the original row. A changed account, restored page or revoked role invalidated confirmation. The member could see the later receipt. A signed-out visitor could not.

**Browser integration before review fixes.** 72 checks passed with no skips or retries. Run `9ce428e3-9771-42b7-9017-23c108af3194` included 43 fixture annotations and 10 recovery fixture manifests. For example, `recovery-cf9f6a5f-0bf8-432c-b0f8-1f5d7f9f50fa` retained `BKG-001` and its later receipt. The browser command covers 70 cases. Two additional isolated checks repeated the M6 English interface scans for Portal and My Okim with local sessions. The service-backed setup was excluded. The 45-table comparison matched after the run. Lint, TypeScript, whitespace and a separate production build passed. Port 3100 kept its original process.

**Review fixes.** A stale portal row showed a different trip title from the signed comparison. The new preview returns its current departure. A full, closed or withdrawn trip redirected an invitation holder to a missing sign-in form. These links now lead to My Okim. For an open trip the invitation link still leads to checkout sign-in. Fresh browser contexts reproduced a difference in callback cookies between eligible, unknown and throttled addresses. Valid requests now have the same visible acknowledgement, HTTP status, callback cookie and action revalidation header in both tested flows. A failed eligibility lookup logs a short error without the address. This does not demonstrate equal response timing. The local check used a simulated HTTPS header and cookie store for secure flags.

**After review.** 45 focused database checks and 16 browser cases passed, including all ten recovery cases, four registration cases and two checkout journeys. Recovery fixture `recovery-e96cd20c-6c78-4845-a17e-a0136056879f` kept the last seat. The wider rerun passed 267 database checks including `p14-5cdc41e9-0580-4743-b5d4-741819017cc0`, 64 unit checks, lint, TypeScript, whitespace and the isolated production build. All before and after database comparisons matched. Cooldown tests produce expected Auth.js notices. The build reports an existing Browserslist data age warning. Actual HTTPS, devices and inbox delivery remain untested.

**Last-seat and first-profile review.** The sign-in query on an invitation could redirect a guest away from the confirmation after they took the last seat. It is consumed once on entry. An unnamed verified account now gets a specific prompt to save a name through My Okim → Profile. Linking still requires a new instructor comparison and explicit direct check. Both regressions failed before the fix. The first rerun exposed a focus race on Chinese mobile. The dialog now closes before focus returns to the saved row. The 45 database checks and all 10 recovery browser cases passed, including fixture `recovery-1efba9a8-c1e2-4a83-ab9f-70a3461ec762`. Cleanup matched the same 45 tables and 11 triggers. A legacy shared-service test assumes a retired name step and explicit cooldown messages. Reconcile with finding 19 before considering any authorised shared run.
