# Overseas guest and member points

> Use Superpowers subagent-driven development for this single change to individual completion.

**Goal** — Follow the [approved overseas rule](../specs/2027-01-01-overseas-points-design.md). From the first new completion using this code, a guest and a member with the same eligible payments earn the same award.

**Architecture** — Reuse the existing locked completion transaction, allocation snapshots, claim and verification functions. Keep one calculation. Preserve unique operations, existing claim deadlines, direct guest confirmation, audit, delivery status and the separate redemption flow.

## Global constraints

- Preserve the dirty checkout on feature/mobile-first at 16bf32d, including findings 13 and 14, and the earlier preview on port 3100. No Git writes, hosted work, real email, migrations, schema changes or deployments.
- Use one local runner with suppressed sends, TIOMAN_REHEARSAL=migrated on loopback port 55433. Capture synthetic fixture IDs and verify all 45 table fingerprints and 11 triggers after cleanup. Exclude the shared suite and migration tests.
- Identical overseas earning rule for future individual completions. One calendar month to verify, inclusive in Malaysia time. No retrospective awards, live settings or rate changes. Keep Tioman, refunds, redemption and document routing intact.

### Task 1 — Apply the existing calculation to all new eligible overseas completions

**Files** — src/lib/portal-actions.ts, src/components/portal-view.tsx, tests/financial-workflow-db/overseas-guest-claims.cjs and tests/tioman/overseas-guest.spec.ts. Adjust directly related helpers or fixtures only as needed.

- [x] Inspect the current completion dialog and both languages. Reproduce unequal eligibility without a guest activation row, and when an obsolete future timestamp is present. First run the new database tests against existing behaviour. Inspect the actual locked completion, ledger, email confirmation and first-verification paths.
- [x] Remove the guest-only activation dependency for new completions. Preserve past records and zero-point handling. Compare guest and member snapshots with identical non-default rates, default settings, FX and rounding. Test one-time credit, confirmed and unconfirmed guests, no duplicate or retrospective claim on replay, zero points, unchanged original validity and deadline, verification at and after the cutoff, resend and refunds. Use the existing tests when they already demonstrate a requirement.
- [x] Show instructors when an invitation applies and how long guests have. Keep the existing mail status honest. Exercise the real bilingual guest journey with the switch absent, and prove that a resend preserves the deadline. Inspect English and Simplified Chinese at 390 and 1280 px. Keep registration, receipt and invoice behaviour intact.
- [x] Run the scoped database and browser checks plus TypeScript and lint. Record failure and pass evidence, IDs, before and after screenshots and cleanup. Do not exercise any shared service.

## Closing checks

Review the combined diff. Run the relevant migrated database and isolated browser regressions serially. Recheck units, lint, TypeScript, an isolated production build, initial state, whitespace, documentation and port 3100. Keep the branch and all work in place.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 --test-skip-pattern='migration preserves' tests/financial-workflow-db/{guest-member-recovery,portal-permissions,diver-directory,manual-points-actions,manual-points-accounting,booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal,tioman-reward-identity,tioman-claim-invitations}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs overseas-guest.spec.ts guest-member-recovery.spec.ts points-settings.spec.ts rewards.spec.ts portal-permissions.spec.ts registration-invitations.spec.ts harness.spec.mjs
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### 1 January 2027 evidence

**Before the change.** The paired guest bookings produced zero claims where one was due, both without the old setting and with a future activation date. The corresponding members earned points. The four browser journeys reproduced the missing verification period in English and Simplified Chinese.

**After the change.** All 23 focused database checks passed, including fixture `3a81c27f-3009-49d3-b776-f9ffdb23fb8f`. The paired payments converted to RM9.76 and RM6.24 after a refund. Both groups earned 15 points at the default RM1 per point and 5 at RM2.50 per point. Whole points were counted per payment. Other cases included zero points, corrected contact details, an earlier completion without a claim, verification at the deadline and one millisecond later, and original expiry after a rule change. The obsolete activation setting was left intact.

**Guest journey.** Four built Chromium journeys passed at 390 and 1280 px in both languages, run `98c82ebb-1dd8-4671-a839-e90dc6c0bb74`, including fixture `overseas-4463e337-ad16-4260-8ffd-032234581b05`. Resending kept the original claim deadline and award expiry. Mail stayed suppressed. TypeScript, lint and the local cleanup comparison passed. All 45 table fingerprints matched and 11 triggers were active. No actual inbox, phone or hosted release was tested.

**Final integration.** With the final guest recovery changes present, 279 database checks and 64 unit tests passed, including database fixture `3487d830-acef-45aa-ab82-787fda6f68d3`. The 34 browser cases above and three extra isolated checks passed with no retries or skips in run `e8244c5f-1fa8-4291-949c-c7435aad7e79`. Two checks repeated the English Portal and My Okim M6 language scans. A 390 px English check scrolled the verification deadline into view and confirmed that the sticky tabs did not cover it at that position. Long addresses scroll inside the input. The guest and recovery cases recorded individual fixture IDs. Lint, TypeScript, whitespace checks and a credential-free production build passed. The deployment preview was untouched. All 45 tables matched the baseline with the 11 required triggers still enabled. The original listener on 3100 stayed in place. Browserslist reports an existing data age warning.
