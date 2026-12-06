# Tioman points, account claims and overseas redemption implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Historical plan, 3 December 2026.** The one-week proposal below was superseded by the inclusive one-calendar-month Malaysia deadline for Tioman and overseas guest completions. The [current status](../../STATUS.md#overseas-guest-booking) covers the implemented overseas invitation and the separate Tioman work.

**Original goal:** Credit an eligible diver exactly once after individual completion, support verified-account signup within one week, and let Iris use the resulting points on an eligible overseas booking.

**Architecture:** A Tioman participant completion creates an entitlement with its own rule snapshot, identity and claim deadline. Issuing it writes one earned lot to the existing append-only points ledger. The same eligibility calculation serves My Okim, Iris’s portal and the redemption transaction.

**Tech Stack:** TypeScript, Drizzle/PostgreSQL, Auth.js database sessions, Next.js, Playwright.

**Spec:** [Agreed workflow](../../plans/TIOMAN-WORKFLOW-AUDIT.md). Requires the [plan 1](2026-12-03-tioman-1-booking.md) participant identity and the [plan 2](2026-12-03-tioman-2-payments.md) settlement/completion contracts.

## Global Constraints

- A transfer, calendar end date, group closure and non-attendance earn zero. A delegated instructor has no effect on award size. Awards belong to each individual, even where a non-diving organiser funded the entire group.
- OW and AOW use separate fixed awards. A required paid retake extends the existing course. Fun dives use net verified spending under the existing overseas earning and rounding rule. Use fixture values for fixed awards until Iris chooses real values. Keep unspecified course kinds unconfigured.
- Running tests uses the plan 1 local database/browser harness, no real mail and one runner. Read STATUS, ownership notes for My Okim, design documents and both preceding handoffs. Protect historical earned lots, existing reversals, source allocation and refund behavior.
- Run each task red/green, review the scoped diff and checkpoint it. Rehearse release separately. Enable earning for a product only when its actual rule, expiry and launch treatment have been agreed and the claim path is available.

## Review Focus

1. A group payer has a verified account but an attendee does not (tasks 1–2).
2. Signup on the deadline, a late page visit and a repeated sign-in (task 2).
3. Duplicate completion, ambiguous email, concurrent account creation or claim (tasks 1–2).
4. An old overseas lot and a new Tioman lot coexist, expire or are partly spent (task 3).
5. A correction after credit or redemption and a release with unset course values (tasks 3–4).

## Task 1 — Calculate an entitlement from individual completion

**Files:** Extend `src/db/schema.ts`, `src/lib/tioman-completion.ts` and the existing `settings` model. Create `src/db/migrations/20261203_tioman_rewards.sql`, `src/lib/tioman-rewards.ts`, `tests/payment-unit/tioman-rewards.spec.ts` and `tests/financial-workflow-db/tioman-rewards.cjs`.

**Interfaces:** Consume `readTiomanCompletion(tx, participantId)`. Implement `ensureTiomanEntitlement(tx, participantId)` and call it within `completeTiomanParticipant` before commit. The entitlement has one unique participant FK, first completion time, normalized individual email if known, deadline, rule/version, points basis, award quantity, expiry and nullable issued customer/ledger reference. Extend the ledger with a nullable, FK-backed unique entitlement source for the earned lot. Existing overseas earned rows keep their booking FK and original fields; historic and adjustment rows may lack a Tioman source.

- [ ] Red tests with synthetic OW=800 and AOW=1200: the fee, a sponsor payment, paid retake and delegated delivery cannot change those quantities. Follow-up without completion has no award. For a fun diver credited RM100.75 and RM50.75 on two source allocations, assert 150 points, not 151. With RM10 returned on the first allocation before completion, assert 140. Audit the allocation source IDs and rate snapshots. Use the integer `cashAward` helper independently for each net payment portion.
- [ ] Run `./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs tioman-rewards.spec.ts` and `./node_modules/.bin/tsx --test tests/financial-workflow-db/tioman-rewards.cjs` against the guarded rehearsal target. Observe the missing implementation failure.
- [ ] Persist entitlement and, if an unambiguous eligible verified customer exists, credit it in the same transaction as individual completion. Store the rule used. A changed setting cannot recalculate a pending or issued award. An unconfigured activity can still be marked completed; record it as unconfigured for Iris, without promising points or starting a claim window. Fixture policy and production settings have separate inputs. Do not silently issue zero-value lots or backdate historical deadlines.
- [ ] Add nonnegative quantities, unique source constraints and indexes for pending claims by normalized email. Rehearse additive migration, rollback before commit, repeat completion and two concurrent issuances. Assert one original completion and at most one earned lot; overseas rows and policies retain their pre-migration fingerprints. Rerun green.

## Task 2 — Match a verified individual and enforce the claim window

**Files:** Extend `src/auth.ts` at verified account provisioning, `src/lib/customers.ts` only as needed for stable verified identity, `src/lib/tioman-rewards.ts`, `src/components/tioman-outcomes.tsx` and plan 3 tests. Keep sign-in, logout, instructor allowlisting and normal name setup intact.

**Interface:** `claimEligibleTiomanAwards(tx, customerId, verifiedUserId, now)` derives the customer/email and verification evidence server-side. Completion and verified signup use the same issuer; neither accepts an arbitrary customer/email pair from a browser. Use one stable lock order across completion, claim and refunds (activity/participant when needed, then verified customer, then entitlement/ledger). Keep existing overseas customer locks compatible.

- [ ] Write tests for already-verified accounts, signup on day 2, day 8, a different email, a sponsor’s email, absent email, duplicate attendee emails for the same activity, merged/unlinked customers and concurrent claim attempts. The organiser’s email is never copied into a participant identity as a fallback. A participant’s own email may be supplied/corrected by Iris with an audit before issuance. Ambiguous identity stays pending for Iris; preserve the original deadline. Do not transfer an issued award merely because a contact field changed.
- [ ] Proposed exact boundary for “within one week” is 168 elapsed hours from individual completion. Store UTC instants and include verification at the exact deadline. Assert success at the boundary and failure 1 ms later. Display the date **and time** in Malaysia time. A timely verification remains eligible if the first rewards page view is later. Record first verified-account evidence at the Auth.js verification event if the adapter’s `emailVerified` timestamp changes on repeat login; never use a later session refresh as the original verification time. Confirm the proposal with Iris before public claim wording.
- [ ] Run both task 1 commands red. Inspect actual Auth.js email callback/adapter behavior with token-insert sign-in. Reconcile pending awards after verified customer provisioning and on an authenticated My Okim read as an idempotent recovery path. Do not perform a full table scan or ledger mutation on every unrelated session. Existing account with a supplied individual email can receive at completion. An attendee without email can still complete; Iris sees what is missing and the actual claim deadline. Rechecking or signup does not restart the clock.
- [ ] Atomically link participant, customer and earned lot; key issuance by entitlement ID. Award expiry comes from the snapshotted rule and original completion time, independent of account signup or the seven-day claim deadline. Test two real connections racing on one entitlement, an injected failure between writes and retry after rollback. Assert zero provider sends and one award. Show Iris “awarded”, pending with deadline, expired claim, or rule unavailable for the appropriate participant.

## Task 3 — Make the same points spendable in all three places

**Files:** Extend `src/lib/points-accounting.ts`, `src/lib/portal-actions.ts` (`redeemPoints`), `app/(site)/portal/page.tsx`, `app/(site)/myokim/page.tsx` and `src/components/my-okim-view.tsx`. Extend plan 2 money actions for eligible downstream corrections. Add cases to `tests/payment-unit/points-accounting.spec.ts` and the plan 3 DB spec.

**Interface:** Extend `spendablePoints(rows, completedBookings, now, issuedTiomanEntitlementIds)` with a default empty final set for existing callers. Accept a Tioman earned lot only if its validated entitlement is issued to that lot’s customer and references a completed participant. Bulk-load the verified entitlement source IDs for the relevant customers in each reader. The redemption transaction obtains them while holding its existing customer lock. An arbitrary ledger row with a null booking ID must never become spendable.

- [ ] Red tests for old-only, Tioman-only, mixed, expired, reversed, wrong-customer and unlinked earned lots; assert the same available balance in both readers and the transaction. Keep existing cash award flooring, expiry order, outstanding negative adjustments and redemption caps. Display course/fun-dive origin using participant data scoped to the authenticated, active customer.
- [ ] Implement a local journey with an eligible scheduled departure, original price RM1,000, RM300 deposit, RM700 final and a synthetic RM0.05/point redemption setting. A student with 800 issued points applies all 800: deposit remains RM300, final becomes RM660. A deposit already recorded blocks the redemption. Test capped redemptions, exhausted lots, replay, and independent legacy overseas-only redemption. Run the task 1 suites plus `./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs points-accounting.spec.ts points-quote.spec.ts`.
- [ ] Wire source-linked cash corrections to fun-dive points. Recompute the individual’s earned amount with the original per-allocation rule, append only the incremental reversal against the issued lot or reduce an unissued entitlement with an auditable correction. Cover correction after partial spend, duplicate correction and a later claim. An ordinary fee adjustment alone cannot recalculate a fixed course award. If a completed certification itself was voided in error, surface it to Iris for reconciliation; no new forfeiture policy was agreed.
- [ ] Audit actual portal quote, ledger debits, final invoice, My Okim and receipt history from the same local booking. Assert the sum of lots consumed matches the redemption, no changes to overseas deposit or historical receipts, and one attendee cannot see another attendee’s email, payment or points.

## Task 4 — Browser journey, adversarial audit and release readiness

**Files:** Create `tests/tioman/rewards.spec.ts`. Use `playwright.tioman.config.mjs` and the guarded session helpers introduced in plan 1. Update `docs/STATUS.md` at implementation handoff with local evidence and unresolved release decisions.

- [ ] First write a failing end-to-end test with one sponsor and three divers. Iris completes two now. One has an existing account; one verifies inside the week. The third pays for a return lesson and finishes later. Exercise the actual auth callback using inserted local verification tokens/sessions, reload My Okim, apply points in Iris’s portal and inspect the overseas invoice. Repeat claim/refresh and validate exactly one earned lot per eligible participant. Verify guest and cross-customer denial, including direct document requests.
- [ ] Run `./node_modules/.bin/playwright test -c playwright.tioman.config.mjs rewards.spec.ts` red then green. Run all three Tioman browser specs in one serial pass, both locales on desktop and mobile. Validate focus, responsive rows, language leakage and the deadline displayed at midnight boundaries. Run the payment-unit suite, plan 1/2 DB regressions and the historical `record-payment.cjs` suite on their verified targets. Finish isolated lint, typecheck, build and diff checks. Record output, zero fixture residue and zero sends.
- [ ] Reconcile an anonymized count from eligible completions → issued/pending/expired entitlements → earned/reversed/redeemed lots → customer-visible available balance. Exercise the migration with mixed historical records and verify old expiry dates and source links survive. Distinguish a permanently expired claim from an issued lot that remains spendable until its own expiry. Record remaining exceptions explicitly.
- [ ] Release checklist for Iris: choose OW/AOW fixed amounts and reward expiry/redemption policy; confirm scope for other course types, the precise deadline display and launch treatment for anyone completing before activation. Keep the earning/claim experience inactive for unapproved products until terms and UI match. Do not substitute fixture values, publish policy text, run shared migrations, or deploy as part of these local gates.

**Example mixed-origin assertion** (fixture-only award and exchange settings):

```ts
expect(myOkim.availablePoints).toBe(800)
expect(portal.availablePoints).toBe(myOkim.availablePoints)
expect(afterRedemption.depositMinor).toBe(30000)
expect(afterRedemption.finalMinor).toBe(66000)
expect(issuedForParticipant).toHaveLength(1)
```

**Exit:** A verified graduate can use their own Tioman award on a later overseas booking in the local end-to-end journey. Handoff includes audit evidence, pending owner policy decisions and the exact scope of any proposed hosted migration.
