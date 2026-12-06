# Tioman Plan 2 local implementation and audit

Plan 2 extends the uncommitted Plan 1 booking workflow on `QwenWork-refactor` at `18b555d`. The fixtures used synthetic people, transactions and bookings. All amounts below are MYR. [Agreed workflow](../plans/TIOMAN-WORKFLOW-AUDIT.md) · [Implementation tasks](../superpowers/plans/2026-12-03-tioman-2-payments.md) · [Booking and database baseline](TIOMAN-PLAN-1-LOCAL.md)

## What Iris can do

In **Portal → Actions → Tioman bookings**, open **Record payment** on the class. Enter the actual payer, bank date and reference and allocate the transfer across named divers. One receipt covers the transfer, even when its divers belong to different booking parties. Iris can print it for a walk-in payer. An unambiguous, already verified payer account receives online access by user ID. A payer providing only a phone number can receive the printed receipt from Iris.

A new named student is quoted at the prospective class size when an agreed tier exists. Each student qualifies for repricing when Iris verifies their own agreed deposit. An outstanding quote or a payment one sen short leaves the class rate alone. The 50% deposit rounds up to the next sen on an odd-sen fee. Additional students beyond the four-person rate table require an individual quote.

Iris previews the effect of a withdrawal on the diver and the remaining class. She can keep the existing rate or use the applicable smaller-group rate. A previously settled student keeps protection against increases. If the original and revised deposits differ, Iris must enter the agreed retention. Recording the decision shows the amount owed back. Recording an actual return requires a source allocation, bank date, amount and reason.

Each student has their own attendance outcome. A weather replacement carries money forward. A required extra lesson remains on the original participant and adds its agreed charge and instructor calendar dates. Iris confirms delivery and, for a delegate, receipt of their report. The completion check uses actual bank dates, the activity or visit date and the reconciled balance. Bank evidence has day precision, so the start-day check includes transfers dated that day. The app cannot establish an intraday payment time. A participant can provide their own email at completion or leave it blank.

## Money examples proved by the local checks

| Event | Student A | Student B | Student C |
|---|---:|---:|---:|
| Mei's RM1,700 transfer | 850 received, 850 outstanding | 850 received, 850 outstanding | — |
| Third student reaches the RM700 deposit | 550 outstanding | 550 outstanding | 700 outstanding |
| Alternative with A already paid in full | 1,700 received, 1,400 fee, 300 due back | 550 outstanding | 700 outstanding |

The original group receipt still has two RM850 lines after repricing. Repeating the committed request returns its original receipt. Concurrent transfers sharing an activity revision serialize. A stale request must be reviewed against current balances.

A separate RM200 fun-dive fixture received RM60 from one payer and RM140 from another. Diver withdrawal retained the agreed RM60 deposit. Returning RM60 on the first source left RM140 net cash and RM80 still owed back. Returning RM80 on the second source left RM60 net and zero outstanding refund. Both original transfer receipts remained intact. A supplier cancellation before delivery made the entire RM200 refundable. A partially delivered package was also exercised with an agreed revised value and with a replacement dive.

## Integration and reproduction

Apply the Plan 1 booking and sales-mode migrations first. The additional [Tioman finance migration](../../src/db/migrations/20261203_tioman_finance.sql) is transactional. The rehearsal exercised empty and populated Plan 1 databases, an injected failure and retry. Row counts and fingerprints of every original column in all 28 original tables survived. The populated test included an overseas SGD booking, payment, allocation and points entry. The deferred constraints rejected an allocation sum one sen short, and a composite foreign key rejected an allocation for another activity.

The [completion reader](../../src/lib/tioman-completion.ts) returns the first recorded completion time, actor, individual email, activity kind and cash by source allocation, including currency, rate and actual refunds. It writes no award or claim deadline. Corrections to an accidentally recorded completion require separate business rules.

Use the loopback PostgreSQL 17 setup and target checks in the Plan 1 report. On the dedicated `okim_tioman_rehearsal` database with both Plan 1 migrations installed, apply the finance migration once. For the migration rehearsal, load the same Plan 1 baseline in the separate local `okim_tioman_finance_migration` database. The historical regression databases have their own name guards and need the Tioman tables for instructor calendar checks. The browser harness creates an isolated production build, disables external email and inserts local test sessions.

```sh
node --test tests/financial-workflow-db/rehearse-tioman-finance.cjs
./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/tioman-*.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs
./node_modules/.bin/playwright test -c playwright.payment-regressions.config.mjs
./node_modules/.bin/tsx --test tests/financial-workflow-db/record-payment.cjs
TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs
```

## Production-build browser cash audit

Iris recorded six transfers. The test read the allocation rows and original receipt lines back from PostgreSQL. It compared the returned amounts with their specific source allocations and checked final balances after reload.

| Transfer | Verified cash | Allocated to | Actually returned |
|---|---:|---|---:|
| 1 | 1,700 | A 850, B 850 | 0 |
| 2 | 850 | A 850 | 300 to the payer of this transfer |
| 3 | 700 | C 700 | 0 |
| 4 | 550 | B 550 | 0 |
| 5 | 700 | C 700 | 0 |
| 6 | 100 | C 100 for the return lesson | 0 |
| **Total** | **4,600** | **Six receipts, seven allocations** | **300** |

| Student | Final fee | Gross received | Cash returned | Net received | Outstanding | Individual result |
|---|---:|---:|---:|---:|---:|---|
| A | 1,400 | 1,700 | 300 | 1,400 | 0 | Completed |
| B | 1,400 | 1,400 | 0 | 1,400 | 0 | Completed |
| C | 1,500 | 1,500 | 0 | 1,500 | 0 | Completed after the RM100 return lesson |

Two fee revisions lowered A and B from RM1,700 to RM1,400. C entered at RM1,400. All three had distinct recorded completion timestamps. Gross receipts less returns equalled RM4,300 in final charges. Points added were zero.

The audit also exercised a third deposit racing a different student's balance payment, a repeated partial refund, late cash after released places were taken, a paid no-show, two successive weather interruptions, and a replacement followed by a paid lesson. The before-delivery full refund is blocked once partial service or attendance is recorded. A missing student email permits attendance to be saved. A supplied address belongs only to that individual.

## Final verification on 4 December 2026

| Local check | Result |
|---|---|
| Shared payment and pricing unit tests | 38 passed |
| Guarded Tioman database and real-action tests | 29 passed |
| Additive migration and rollback rehearsal | 1 passed, all 28 original table fingerprints preserved |
| Isolated production-build Chromium journeys | 15 passed, including all four money and completion journeys in English and Simplified Chinese at 390px and 1280px |
| Historical overseas booking and payment regressions | 5 database-backed cases and 9 payment-action cases passed. The action suite recorded 47 instructor calls and zero attempted sends. |
| Source and build | ESLint, TypeScript, isolated production build and whitespace checks passed. The offline build skipped Google Fonts stylesheet optimization. |
| Cleanup | The guarded Tioman database ended with the original Iris instructor and zero rows in the other 35 public tables. PostgreSQL stopped cleanly with no other clients. Its data directory remains at `/private/tmp/okim-plan1-run/pgdata`. |

The browser journeys checked keyboard submission, reload, the itemized RM1,400 course plus RM100 visit, printable receipts and unauthorized access. Iris and the verified payer could open the group receipt. The signed-out visitor, unrelated account and another participant could not obtain its data. The existing overseas receipt and new SGD reservation also rendered successfully. A separate visual inspection covered both mobile receipt layouts. Final logs and 12 synthetic screenshots are in `/private/tmp/okim-plan2-run`.

Verification used disposable local data and Chromium. Owner visual acceptance, live bank reconciliation and hosted release are outside this evidence. Port 3100 had no listener at the initial check and was reserved throughout. All application changes remain uncommitted. No hosted migration, shared-service test, policy publication, push or deployment was performed.
