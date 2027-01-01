# Payment Corrections Implementation Plan

> **For agentic workers** — Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Use the checkboxes to track progress.

**Goal** — Let Iris reconcile one real bank credit to the correct diver, amount and bank date without manufacturing a refund.

**Architecture** — Append replacement payments or transfers, allocations and receipts in the existing tables. Use uniquely keyed events in `audit_log` for supersession, private bank evidence and retry outcomes. Every cash reader must exclude superseded rows. Retain these events with financial records, including in backups. Restoring cash without the events or reverting to older readers would double count it.

**Tech stack** — Node 24, Next.js 16, TypeScript, Drizzle, PostgreSQL, Playwright.

**Spec** — [Approved local design](../specs/2026-12-31-payment-corrections-design.md)

## Global constraints

- Verify the Iris owner account server-side. No CTO approval step. Keep evidence and reasons private.
- Keep screenshots outside the app. Record real refunds separately. Use integer minor units, existing booking terms and immutable receipt snapshots.
- Work in the existing uncommitted checkout. No commits, pushes, deployments, schema changes, real sends or hosted writes. Preserve port 3100.
- Use `TIOMAN_REHEARSAL=migrated`, loopback port 55433, suppressed mail, one runner and recorded synthetic IDs. Compare all table counts and ordered fingerprints before and after tests.
- Keep one language at a time in Portal and My Okim. Inspect the existing rendered views before editing them.

## Review focus

1. An old form submitted after a correction must neither repost the credit nor send the obsolete receipt.
2. Identical amounts on the same day can represent two genuine bank credits.
3. Correcting an earlier instalment can change later receipts and the amount refundable on withdrawal.
4. Removing a mistaken Tioman deposit can invalidate a group rate, secured place or prior settlement.
5. A previously shared receipt URL must never disclose the other diver or the replacement reference.

---

### Task 1 — Identify bank credits across both workflows

**Files** — Create `src/lib/payment-evidence.ts` and `tests/financial-workflow-db/payment-evidence.cjs`. Update `src/lib/payment-actions.ts`, `src/lib/tioman-payment-actions.ts`, both payment forms and their fixture builders.

- [x] Test same bank ID against two bookings and across workflows, including concurrent requests. Assert `savedCount === 1`. Check matching retries, changed intent, distinct statement lines, missed responses, and a delivery exception after commit.
- [x] Run the database command below with `payment-evidence.cjs` and confirm the existing fresh-entry gap.
- [x] Implement `parseEvidence(form: FormData): BankEvidence` for a receiving account label and bank ID or statement period and line. Keep the payer-facing reference separate. Under a shared transaction lock check recorded evidence, then possible legacy matches by amount, currency, day and reference. Require specific distinct evidence for equal credits. Support linking an older receipt without rebooking cash. Bind evidence to the request key. Keep the saved result on dispatch failure.
- [x] Rerun the new tests and the existing overseas and Tioman payment guards. Confirm failure before commit leaves neither money nor evidence.

### Task 2 — Make superseded records historical across all readers

**Files** — Create `src/lib/payment-history.ts` and `tests/financial-workflow-db/payment-history.cjs`. Update `src/lib/{payment-queries,payment-documents,portal-actions,overseas-guest-claims,overseas-guest-mail,overseas-guest-identity,tioman-finance,tioman-visits,tioman-refunds,tioman-completion-facts,tioman-portal-data,tioman-documents,tioman-document-mail}.ts`, the receipt route and Portal data.

- [x] Seed an original and replacement. Assert only one current receipt, one refund source and one award basis. Check old links with the two owners and an unrelated viewer. Replay the old request and try a mail retry. Assert zero obsolete sends.
- [x] Run `payment-history.cjs` and confirm the double count before adding the filters.
- [x] Implement `currentCash(flow: 'overseas' | 'tioman', id: SQLWrapper): SQL` with a correlated exclusion by original payment or transfer ID. Use the same rule for direct SQL, including bank-date settlement, eligibility for first-payment redemption, guest claims and document retries. Preserve authorisation before showing a neutral withdrawn notice.
- [x] Lock the relevant outbox rows when retiring documents. Block in-flight delivery, prevent later sends under lock and retain prior dispatch status for Iris. Recheck both document flows and verify replacement-only amounts.

### Task 3 — Correct active overseas bookings

**Files** — Create `src/lib/payment-correction-actions.ts`, `src/lib/overseas-corrections.ts`, `tests/financial-workflow-db/overseas-corrections.cjs`. Share posting logic with `src/lib/payment-actions.ts` and the existing schedule calculations.

- [x] Reproduce Amy to Ben, RM500 to RM450, date only and duplicate retirement. Assert `[amyReceived, benReceived, refunded] === [0, 50000, 0]` in minor units for the move. Test a later payment crossing stages, a real subsequent refund, a prior redemption, an unauthorised caller, changed previews, double submit and rollback.
- [x] Confirm `overseas-corrections.cjs` fails before implementation.
- [x] Implement `previewCorrection(form: FormData)` and `saveCorrection(form: FormData)` with a shared server calculation. Bind confirmation to the input, versions and consequences. Recheck Iris, evidence, claim and mail state, departure, currency, eligibility and limits under locks. Return an identical retry before stale checks. Lock trip, sorted customers and sorted bookings in order.
- [x] Replay effective credits in original order using stable tie breakers. Append only changed receipts, preserve original times and rates, record the actual correction time separately, queue guest copies, increment affected revisions and recompute deposit confirmation without releasing capacity. Preserve discounts and reject redemption chronology conflicts. Save the complete audit and result atomically.
- [x] Rerun the tests through completion. Verify briefing visibility, original snapshots, receipt totals and a single corrected award.

### Task 4 — Correct Tioman payer allocations

**Files** — Create `src/lib/tioman-corrections.ts` and `tests/financial-workflow-db/tioman-corrections.cjs`. Reuse the correction actions, `tioman-payment-actions.ts`, `tioman-bookings.ts`, `tioman-pricing.ts` and `tioman-roster-price.ts`.

- [x] Test a sponsor paying for several participants, a wrong participant, changed amount and date, duplicate retirement, lost deposit, released or overdue hold, changed tier, protected fee, attendance and prior refund. Assert one current payer receipt and `sum(allocations) === totalMinor`. Blocked changes must leave all rows intact.
- [x] Confirm the failures with `tioman-corrections.cjs`.
- [x] Under calendar, activity, party and participant locks, share the same preview and save calculation. Check version, start day, capacity, shop reconfirmation and participant eligibility. Recompute deposit and settlement flags from valid cash history. Block fee conflicts and unsupported outcomes for Iris. Append a reconciled transfer and split where needed, keep the payer and document owner fixed, and increment the activity version once.
- [x] Rerun the tests including start-day settlement, subsequent real refunds, spend-based and fixed completion awards.

### Task 5 — Verify Iris’s workflow and reconcile the record

**Files** — `app/(site)/portal/page.tsx`, `src/components/{portal-view,record-payment-dialog,tioman-payment-form,payment-correction-dialog}.tsx`, `app/(site)/receipt/[paymentId]/page.tsx`, `tests/tioman/payment-corrections.spec.ts`, launch report and status.

- [x] Add failing owner and non-owner journeys in English and Simplified Chinese at 390 and 1280 px. Assert a preview is required and hidden private data never reaches other viewers.
- [x] Add **Correct payment** in Money, reuse the existing dialog and show before/after balances, confirmation changes, blocked reasons and previously shared copies. Editing invalidates the preview. Show the saved receipt and forwarding status separately.
- [x] Verify phone and desktop rendering, keyboard focus, dismissal, long text, stale data and uncertain retries. Compare Portal, My Okim and direct links for both accounts.
- [x] Run scoped regressions, lint, typecheck, isolated build and whitespace checks. Confirm fixture cleanup and port 3100. Record results, remaining exceptions and Iris’s outstanding rehearsal separately from release approval.

### Task 6 — Check eligibility after a prior decision stops applying

**Review addendum.** The initial correction plan covered retaining an earned place and losing one. Integration review identified a further case where the place is lost and then earned again on new terms.

- [x] Extend `tests/financial-workflow-db/tioman-corrections.cjs` with loss at RM840, requalification at RM900 and a correction down to RM870. In `src/lib/tioman-corrections.ts`, distinguish an uninterrupted earlier qualification from a new one. Block ambiguous histories for Iris. Do not change a secured place when its original deposit is still intact.
- [x] Check an overseas new-payment form when every candidate disappears after review. In `src/components/record-payment-dialog.tsx`, clear outdated confirmation and show a fresh review state without losing the retry after a transport failure. Verify in the local browser.

## Local commands

Run each only against the guarded environment. Select the task’s test file during development.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/{payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs payment-corrections.spec.ts money-completion.spec.ts overseas-guest.spec.ts rewards.spec.ts
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

## Evidence before implementation

On 31 December the existing Tioman group payment and overseas guest journeys each passed at 390 px in English and 1280 px in Simplified Chinese on the isolated local production build. Email was suppressed. The existing Tioman dialog already scrolls on a phone. Keep the correction preview and confirm action reachable inside the dialog. All 45 table counts and fingerprints matched after cleanup. These four checks establish the baseline only.

## Local evidence on 31 December

The rehearsal used loopback 55433 with all 11 triggers enabled and email suppressed. All 45 tables matched the original counts and ordered fingerprints after the database and browser runs. Test logs record the individual IDs. The concurrent credit and correction fixture roots were `evidence-5e982363-7ece-4aee-b0f7-d600627c56f1` and `correct-race-f8af72cf-3210-47aa-8d56-b2d2959f2e25`. The four browser correction roots follow.

- `correction-d9bbc642-b305-44d1-b273-f51b22204e88`
- `correction-77752582-d064-41f2-af01-098f280b7472`
- `correction-e2e5447f-4dda-4d3b-9abf-6e2b08ffbc71`
- `correction-2258fb5d-4fe2-4114-9394-60cf4dbac3d5`

See the [launch record](../../reports/2026-12-30-launch-readiness.md#31-december--finding-04-follow-up) for results, operating limits and release checks. Iris still needs to rehearse these decisions. The pre-existing preview on port 3100 serves the earlier build.
