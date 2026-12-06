# Tioman rewards and overseas redemption | Local rehearsal

On 6 December 2026 the Plan 3 changes were tested on the shared working tree on `QwenWork-refactor` at `18b555d`, with the completed local Plan 1 and Plan 2 changes in place. All amounts and policy settings below are synthetic.

## Cash, completion and ownership

| Rehearsal | Expected and observed result |
|---|---|
| Sponsor pays for three Open Water participants | The sponsor earned 0. A received 800 at completion. B had a pending award until verifying their own address on day two. C received 800 after finishing a paid return lesson. |
| Delegated Advanced Open Water course | A verified instructor report and completion after a paid retake produced one 1,200-point lot for the diver. |
| Two fun-dive transfers | RM100.75 and RM50.75 earned 100 + 50 points. A RM10 refund against the first allocation changed its contribution to 90. A later claim issued 140. For an already issued 150-point lot, the ledger retained the original lot and appended a 10-point reversal. |
| Course cash correction | A RM10 return against C’s original transfer reduced the agreed total from RM1,500 to RM1,490. The paid RM100 lesson, original receipt, first completion and fixed 800-point lot remained in the record. A certification error can be flagged with a reason for Iris to review. |
| Scheduled overseas departure | My Okim and Iris showed A had 800 available. At the fixture exchange value of RM0.05 per point the transaction debited 800 from A’s lot. The RM300 deposit stayed RM300 and the final instalment fell from RM700 to RM660. A deposit already recorded blocked redemption. |

At the end of the three-diver journey there were three completed participants, three issued entitlements, 2,400 earned points, 800 redeemed and 1,600 available. A held 0, B and C held 800 each. All three claim deadlines came from their original completions. The fun-dive refund scenarios ran separately. When a refund covers points already written off at expiry, the balance calculation removes the overlap so it cannot charge another lot twice. Actual over-redemption still reduces the available balance.

## Identity, time and independent review

The fixture accepts verification through the exact UTC instant 168 hours after individual completion. Verification one millisecond later fails. A timely verification still qualifies when the diver next signs in after the deadline. Iris sees the local date and time in Malaysia. An unconfigured product records completion without a claim window.

Auth.js refreshes its verification timestamp on repeated email sign-ins. The migration preserves the earliest available evidence for each current address, and the local browser exercised the email callback using a single-use test token. A signed-in My Okim read also recovers eligible pending awards. The staff correction action audits the original and corrected individual address. When two divers shared an address, correcting one allowed both verified identities to be checked against their original deadlines.

Independent review identified a race between first signup and an uncommitted completion, a refund overlapping a previously posted expiry, pending awards left behind after a shared-address correction, and spending after an account was merged or unlinked. Regression tests cover those findings. Two physical database connections reproduced the signup race before the fix and showed it issuing one lot afterward. Separate tests covered concurrent claims, injected failure between ledger insertion and linkage, wrong customers, duplicate verified addresses and missing addresses.

## Verification on 6 December 2026

| Local check | Passed |
|---|---:|
| Shared accounting, pricing and payment unit checks | 42 |
| Tioman database and real action checks across Plans 1–3 | 52 |
| Finance and rewards migration rollback rehearsals | 2 |
| Historical overseas database regressions | 5 |
| Historical overseas payment-action regressions | 9 |
| Isolated production-build Chromium journeys | 19 |
| **Total** | **129** |

Each browser journey used one serial worker and an isolated loopback app with email disabled. The four rewards journeys ran in English and Simplified Chinese at 390 px and 1280 px. They exercised keyboard entry, the actual verification callback, a repeat login, the Malaysia-time deadline near midnight, personal points history, a source-linked correction, redemption, the final invoice, and guest and cross-customer document denial. Visual review also caught a ledger posting that displayed the next day's date in Malaysia. The fix writes explicit posting instants and formats reward dates in the same timezone on server and browser.

ESLint, TypeScript, the isolated Next.js production build and whitespace checks passed. The offline build skipped Google Fonts stylesheet optimization. The historical action suite recorded 47 synthetic instructor invocations and zero attempted sends. The final database inspection covered all 37 public tables. Only the original Iris instructor remained, all cash immutability triggers were enabled, and PostgreSQL stopped cleanly. Port 3100 stayed reserved. All work remains local and uncommitted.

Logs and 16 synthetic screenshots are in `/private/tmp/okim-plan3-run`. The full browser run is in `browser-final.log`, database results in `tioman-db.log`, and fixture verification in `cleanup.log`. The sticky site header overlaps part of the invoice title in the cropped screenshots. The full payment schedule and totals are visible. This rehearsal used Chromium and disposable data. Owner visual acceptance and hosted verification remain separate.

## Migration and release decisions

The [proposed rewards migration](../../src/db/migrations/20261203_tioman_rewards.sql) follows the Plan 1 booking and catalog migrations and the Plan 2 finance migration. It adds the first-verification timestamp and trigger to users, a participant-entitlement table, a nullable unique entitlement source on earned ledger lots, and lookup indexes and checks. It copies the verification timestamp currently available for existing users. Earlier timestamps overwritten before the migration cannot be reconstructed from that field.

An injected failure rolled back the DDL on a disposable database with a historical completion, policy, overseas payment, earned lot, reversal and expiry. The retry preserved fingerprints of all original columns in all 36 Plan 2 tables. It created zero historical entitlements and installed no reward settings. The illustrative course amounts, expiry and exchange value exist only in test fixtures.

After the rehearsal, the owner confirmed the earning categories. Open Water and Advanced Open Water earn fixed Welcome Points. Fun dives, scuba refreshers and other Tioman courses earn under the overseas trip spending rule. Each diver earns whole points on net verified spending, rounded down separately for each payment allocated to that diver. A refund reduces the net amount of its original allocation. The original 129 checks above used RM1 per point and covered spend-based awards for fun dives. Subsequent local tests exercised the same earning and source-linked refund behavior for refreshers and other courses.

In Portal → Settings → Okim Points rules, Iris enters the number of points needed to redeem RM1. The default is 20 points for RM1. Existing rates are read in their original units and previous discounts keep their recorded amounts. The separate Tioman Welcome Points form lets Iris set or clear the two fixed awards while preserving existing completion snapshots and policy activation settings. The original rehearsal left the claim deadline and launch choices open. Decisions #52 and #55 subsequently confirmed the one-calendar-month deadline, prospective activation and retention of the current defaults and bilingual wording. The [overseas guest handoff](../STATUS.md#overseas-guest-booking) records the later local verification. Hosted migration, shared-service checks, policy publication, commit, push and deployment each need separate authorization.

The follow-up rehearsal passed 141 checks across payment units (46), Tioman database behavior (55), migration rollback (2), overseas regressions (6), overseas actions (9) and production-build browser journeys (23). In the redemption transaction, changing the rate from 20 to 25 updated the quote for 800 points from RM40 to RM32. The RM32 discount reduced the final instalment to RM668 after a RM300 deposit and kept its value when Iris restored the rate to 20. Both course fields saved independently in English and Simplified Chinese at desktop and mobile widths. The final database check found one original instructor and zero fixtures across 37 tables. PostgreSQL stopped cleanly. The local logs and eight settings screenshots are in `/private/tmp/okim-points-settings`.

## Configurable spending rate

Iris can enter ringgit and sen per earned point. Historical settings keep the effective RM1 rate until she saves a new amount. At RM3 per point, Tioman allocations of RM100.75 and RM50.75 earned 33 and 16 points. A later RM10 refund on the first allocation left 46 points, even after Iris changed the rate to RM2. In the overseas test, net payments worth RM120 and RM100 earned 40 and 33 points. The independent review verified the existing proportional refund rule on the original overseas award. Refunding half the first source reversed 20 points after the earning rate changed to RM8.

All 144 local checks passed, including 49 payment units, 55 Tioman database checks, two migration rehearsals, six overseas regressions, nine overseas action tests and 23 production-build browser journeys. Iris saved a fractional earning rate alongside the separate redemption rate in English and Simplified Chinese at 390 px and 1280 px. My Okim showed the configured rate in each locale. ESLint, TypeScript and the isolated production build passed. The 37-table fixture check found only the original instructor and PostgreSQL stopped cleanly. Local logs and screenshots are in `/private/tmp/okim-earn-settings`. The policy seed still describes RM1 per point. Review that wording against the chosen launch settings before publishing a new version.

## December 6 follow-up on expiry and claims

The local implementation supersedes the 168-hour fixture above. Iris can set separate validity periods for OW/AOW Welcome Points and all other earned points. Each defaults to 12 calendar months. Future Tioman and overseas awards take their expiry from individual completion. Eligible Tioman participants have one calendar month to verify the address recorded for them, including participants who arrive certified and have no My Okim account. The deadline includes the exact final instant and uses the Malaysia calendar.

The follow-up passed 50 unit checks, 25 Tioman rewards and identity database checks, nine overseas payment-action checks and eight production-build browser journeys in English and Simplified Chinese on mobile and desktop. Lint, TypeScript and the isolated production build passed. The implementation and verification were local.
