# Manual points grants implementation plan

**Goal** Let Iris award points to several verified members from one scrollable dialog in Portal → Divers.

**Architecture** Use a distinct manual award in the existing append-only points ledger, a private batch receipt and a stable operation key. Feed manual awards into the same expiry, redemption and restoration logic used by My Okim and Portal. [Approved design](../specs/2026-12-08-manual-points-grants-design.md)

## Constraints

Local work on main. Keep port 3100 available. Use disposable PostgreSQL and suppressed email. Preserve private reasons and existing awards. Hosted changes and release operations need separate approval.

## Tasks

- [x] **Award and membership.** Share the verified directory membership predicate. In a new server action, page through eligible members by name or email. Award one positive integer amount per member with an Iris-only reason and inclusive Malaysia expiry. Revalidate identity and eligibility, lock in consistent order, and record the complete batch once. Exercise invalid accounts, search beyond page one, concurrent retry and rollback on the guarded database.
- [x] **Points accounting.** Extend the ledger type and spendable-points reader for a manual award. Confirm no older or unlinked earned row becomes eligible. Label the award and selected expiry date in My Okim and Portal. Restrict the reason to Iris; check the actual data sent to member and non-owner views. Test redemption, remaining-validity restoration and both sides of the expiry cutoff.
- [x] **Portal dialog.** Add one Award points button, use the existing accessible portal dialog, and retain selection across searches and scrolling. Show the count, total, shared amount, expiry and reason. Keep one operation key through an uncertain outcome, with affirmative confirmation only after a saved batch.
- [x] **Verify the complete journey.** Exercise Iris and diver sessions in EN and Simplified Chinese at 390 and 1280 pixels on the guarded production build. Recheck affected financial and directory paths, typecheck, lint, inspect both screen widths, check fixture cleanup and stop the rehearsal database.

## Local verification, 8 December 2026

The production build, TypeScript, lint, 51 payment unit checks, 37 guarded database checks and 17 browser journeys passed. The four manual-award journeys also passed with explicit load-more and hidden-selection removal checks. A dropped reply after commit was recovered on refresh after one recipient lost eligibility. Member and non-owner portal responses omitted the private reason. The disposable database returned to its baseline instructor and was stopped. Email was suppressed throughout.
