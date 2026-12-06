# Tioman payments, repricing and completion implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Iris records one transfer for one or more divers, reconciles changes per person and records their individual outcomes, including paid return lessons.

**Architecture:** Attach cash movements to an actual payer and allocate exact amounts to participants. Keep price changes, refund obligations, actual cash refunds and attendance distinguishable. Use the existing instructor authentication, payment dialog patterns and transaction conventions.

**Tech Stack:** TypeScript, Drizzle, PostgreSQL, Next.js App Router, Playwright and Node's test runner.

**Spec:** [Agreed workflow](../../plans/TIOMAN-WORKFLOW-AUDIT.md). Requires [plan 1](2026-12-03-tioman-1-booking.md) and supplies individualized completion facts to [plan 3](2026-12-03-tioman-3-rewards.md).

## Global Constraints

- Read STATUS, AGENTS, CLAUDE and the working tree before editing. Use the isolated, guarded local target and browser harness from plan 1. Preserve scheduled-trip money, historical documents and active ownership changes. Verify both locales and desktop/mobile UI against the design and content documents.
- Course deposit is 50%. Fun-dive deposit defaults to 50% with an amount set by Iris. Full settlement precedes the class or dive. Use integer MYR minor units, including allocations and refunds. For half-cent splits propose rounding the deposit up one sen, with the balance absorbing the remainder. Document the convention on the quote.
- Lock in a consistent order (calendar first if needed, then activity, party/participant IDs in sorted order, then source transactions). Verify instructor, revision and mutation key at the server. Replay of the same committed intent returns the original result. Check operation keys before rejecting a replay as stale.
- For each task run its failing test, implement the change, rerun green, inspect the diff and make a scoped checkpoint. No shared migrations, published customer policy updates, real email, owner-preview rebuild or full-suite runs.

## Review Focus

1. One sponsor pays for several divers across booking parties on the same activity (task 1).
2. A third deposit simultaneously reprices a class while Iris records another payment (task 2).
3. A reduction creates an amount owed back to a customer who paid in full (tasks 2–3).
4. A partial refund is retried or exceeds its original source (task 3).
5. A paid student needs a return lesson after classmates have finished (task 4).

## Task 1 — Record one payment, its participant allocations and receipt

**Files:** Extend `src/db/schema.ts`, create `src/db/migrations/20261203_tioman_finance.sql`, `src/lib/tioman-finance.ts`, `src/lib/tioman-payment-actions.ts`, `tests/payment-unit/tioman-finance.spec.ts` and `tests/financial-workflow-db/tioman-money.cjs`. Extend the instructor portal and create `src/components/tioman-payment-form.tsx`.

**Interfaces:** `readTiomanAccount(tx, participantId)` returns current fees, agreed deposit, gross receipts, actual refunds, net received, outstanding amount and refund due. `recordTiomanPayment(form: FormData)` takes one payer, bank date, reference, total, per-participant amounts, activity revision and unique key. Returns saved transaction and receipt IDs, field errors, stale state or reconfirmation required.

- [ ] Write failing pure and real-action tests. For a sponsor’s RM1,700 payment split RM850/RM850, assert one transfer, one immutable receipt, two allocations totalling 170000 minor units and zero awards. Assert a mixed-activity allocation, an allocation total off by one sen, zero/negative cash and an overpayment at entry fail atomically. Test a payment in full and a partial incoming amount below the deposit threshold.
- [ ] Run `./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs tioman-finance.spec.ts` and `./node_modules/.bin/tsx --test tests/financial-workflow-db/tioman-money.cjs`. Verify failures on the guarded target before coding.
- [ ] Add append-only transfer, allocation and price-change records, receipt snapshot and source-linked refund records. FK each allocation to its participant and activity; guarantee cross-activity references cannot pass. Persist payer identity/contact separately from participants and optional account. Store quote details used to verify the payment. Reuse money parsing and integer bounds from `src/lib/payment-schedule.ts`; the overseas stage validator requires deposits with absolute due dates.
- [ ] Record all allocations and receipt in one transaction. Lock activity before evaluating the class roster. Part payment leaves a remaining amount due. Recheck assignment and shop availability if a hold lapsed or space was never guaranteed; a released party needs explicit reconfirmation before a late transfer is recorded. Show individual received/outstanding amounts in one Record payment action. A full payment still identifies the agreed deposit portion.
- [ ] Rehearse additive migration, injected rollback, duplicate-key replay, conflicting-key reuse, concurrent transfers and actor authorization. Confirm the total of allocations equals each transaction amount and the original overseas tables retain their fixture fingerprints.

## Task 2 — Reprice the class when the verified roster changes

**Files:** Create `src/lib/tioman-pricing.ts`. Extend `src/lib/tioman-finance.ts`, `src/lib/tioman-payment-actions.ts`, the booking and payment forms, and both finance tests. Source course tier amounts from the same definitions used in `app/(site)/courses/page.tsx`; consolidate those local facts once and snapshot the agreed tiers on the activity. Retain manual quotes for services without tiers.

**Interface:** `previewTiomanReprice(activity, participants, rosterChange)` returns each person’s before/after fee, paid amount, new balance and refund due. Commit the preview under the same lock and revision as the roster/payment change. On withdrawal Iris chooses the applicable smaller-group rate or retains the agreed lower rate.

- [ ] Test the exact Open Water example: two deposits of 85000 on fees of 170000; incoming third student quoted at 140000 and paying 70000. Assert original students owe 55000 each, the third owes 70000. If an original paid 170000, assert refund due 30000 and unchanged cash history. Unverified enquiries and insufficient deposits leave prices untouched.
- [ ] Run the two task 1 commands red. Quote an incoming participant using the prospective group size; trigger the tier only when their own agreed deposit is verified. Use the agreed snapshot for OW and AOW, including the same rate for three and four at the displayed tiers. No invented fifth-person tier. Partial or grouped payments trigger at most one final recalculation for the newly qualifying roster. Show Iris the amount being collected versus credits/refunds already owed.
- [ ] Preview withdrawal effects before submission. With two remaining unpaid balances, Iris may apply the two-person price or keep the lower fee. Protect previously fully settled students from upward group repricing; allow subsequent decreases. Retain the settlement fact even across later refunds. A new charge for an explicitly agreed extra lesson is a distinct charge. Record old/new fees, reason, affected IDs and actor.
- [ ] Test simultaneous joining payments, stale posted previews, withdrawal after settlement, a private group and adding a person to an unrelated class. Verify no duplicated adjustments and that historical receipt snapshots still show the actual original amounts. Rerun both commands green.

## Task 3 — Record cancellations, refunds and partial delivery

**Files:** Extend `src/lib/tioman-finance.ts`, `src/lib/tioman-payment-actions.ts`, `src/components/tioman-payment-form.tsx` and finance specs. Create `src/lib/tioman-documents.ts` and integrate the Tioman receipt namespace in `app/(site)/receipt/[paymentId]/page.tsx`. Reuse print and viewer patterns from `src/lib/payment-documents.ts` without joining legacy payment IDs to Tioman allocations.

**Interfaces:** `previewTiomanCancellation(participantId, cause, account)` quotes retained deposit, waived unpaid charges and amount owed back. `recordTiomanRefund(form: FormData)` references original allocation(s), bank date, amount, reason and version. Refund due decreases only when cash is recorded as returned.

- [ ] Red tests: RM200 fun dive, RM60 agreed deposit, RM200 received → diver withdrawal owes back RM140. Supplier cancels before delivery → reschedule or refund RM200. A partly delivered two-dive package → reschedule the missed portion or Iris records the agreed revised value and refund. A returned RM60 leaves RM140 net on a RM200 payment. For a rescheduled or interrupted course, retain its participant ID and existing cash.
- [ ] Run finance specs red. Snapshot the retained deposit from the agreed effective quote, including any documented repricing. Display the retained/refundable amounts for Iris before committing; if the original and revised deposit terms conflict, require Iris to resolve the agreed amount explicitly within cash actually received and audit the decision. Never silently infer an additional forfeiture from the balance or collect a cancellation fee not agreed with the customer.
- [ ] Separate entitlement from actual refund; allow source-linked partial refunds up to the remaining original paid portion, including if two people funded one participant. Maintain immutable receipts for payer handover. Let Iris print/provide a receipt without requiring an organiser account. For online access, use authenticated payer ownership or instructor authorization; a participant in the same group cannot access another payer’s receipt or other divers’ private details.
- [ ] Rerun cancellation/refund races, twice-submitted refund, cross-source/cross-party allocation rejection, over-refund, cancellation after repricing and unauthorized receipt access. Verify the payer’s statement, receipt and participant balances reconcile and earlier overseas receipts render unchanged.

## Task 4 — Individual attendance and charged follow-ups

**Files:** Create `src/lib/tioman-completion.ts`, `src/components/tioman-outcomes.tsx` and `tests/tioman/money-completion.spec.ts`. Extend `src/db/schema.ts` and the plan 2 migration with individual outcome, timestamp and follow-up charge/visit links. Expose the instructor-only `recordTiomanOutcome(form: FormData)` action from `src/lib/tioman-payment-actions.ts`. Wire it into the portal. Extend `tests/financial-workflow-db/tioman-money.cjs`.

**Interface for plan 3:** `completeTiomanParticipant(tx, participantId, expectedRevision, actor)` persists one immutable first completion instant and actor. `readTiomanCompletion(tx, participantId)` returns activity kind, participant email, participant ID, completedAt and their net verified cash per source allocation (MYR, rate snapshot, refunded minor units), or no eligible completion. Derive figures from the financial records. Plan 3 joins this transaction to the award entitlement.

- [ ] Red tests: paid students A/B finish, C needs a later charged dive. A/B have separate completion instants. C has none until the extra lesson is delivered and settled. A future activity, unpaid amount, no-show, supplier cancellation, pending refund or unresolved partial delivery cannot generate a completed eligible award. Require Iris’s actual attendance confirmation on/after the activity’s end day. A repeated click leaves the original timestamp untouched.
- [ ] Run `./node_modules/.bin/tsx --test tests/financial-workflow-db/tioman-money.cjs`. Implement independent outcomes for each person. Record the follow-up visit against the original participant, with its agreed charge, dates, instructor/shop and calendar check from plan 1. Support a weather carry-forward of amounts already paid without automatically imposing a retake charge. A subsequent optional recreational dive creates a separate activity. Preserve the one-group calendar entry when scheduling the individual return. Show full payment due before the class/visit starts and surface unpaid balances.
- [ ] Exercise a real EN/ZH desktop and mobile portal journey from incoming group payment → repricing → source refund → individual outcomes and receipt. Run `./node_modules/.bin/playwright test -c playwright.tioman.config.mjs money-completion.spec.ts`. Check keyboard interaction, reload state and that each number matches persisted rows.
- [ ] Run both task 1 suites green and `./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs`. Run the pre-existing guarded overseas server-action suite `./node_modules/.bin/tsx --test tests/financial-workflow-db/record-payment.cjs` on its own named, migrated disposable database. Finish isolated lint, typecheck, build and diff checks as in plan 1.

**Example assertion after the third verified deposit** (the fixture uses MYR minor units):

```ts
expect(originalStudents.map(s => s.outstandingMinor)).toEqual([55000, 55000])
expect(thirdStudent.outstandingMinor).toBe(70000)
expect(receiptsForThirdTransfer).toHaveLength(1)
```

**Exit:** For the synthetic multi-party example, attach anonymized before/after balances, grouped sums of each payment and refund by source, receipt count, fee revisions, final outcomes and cleanup counts. Report any unexercised cases. An audit passes when all allocations reconcile to cash, refunds stay within source amounts, one transfer produces one receipt and completion is individual. Plan 2 earns no points on its own. Do not start real claim deadlines until the approved rewards flow is available.
