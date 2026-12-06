# Policy v1 update — sibling note (2026-11-22, multi-deposit chat)

Jeff: "update policy term sheet and publish as v1." This OVERRIDES the #31
freeze (v1 was to stay untouched until go-live; wording was to go to a v2
draft). Owner call — the multi-deposit term sheet is now the live v1.

## What changed

- `scripts/seed-policies.ts`: refund + terms v1 bodies rewritten (EN + 简体中文)
  to carry the locked multi-deposit clauses (OPC/MULTI-DEPOSIT-FLOW-PLAN.md
  #1–14): 2+ fixed deposits on stated dates + balance, past-due stages due
  immediately, deposits non-refundable on diver-initiated exits, balance
  refundable on withdraw/no-show, operator-cancel → full refund incl. deposits,
  postponement → accept new dates or full refund, slot confirmed at deposit 1 /
  missed stages reviewed not auto-released.
- Privacy v1 UNCHANGED.
- Published by running `node scripts/seed-policies.ts` (idempotent upsert of
  v1). The portal editor (`publishPolicyVersion`) always creates a NEW immutable
  version (v2+) and cannot write v1 — the seed is the only v1-in-place tool.
- DB confirmed: only v1 exists per kind, so public `/refund-policy` + `/terms`
  (latestPolicy, noStore) now serve the new text.

## Spec impacts (kept green)

- tests/m6-policies.spec.mjs: refund section heading kept as "How refunds work"
  / "退款如何运作" (line 13/26/39); refund numbered situations still exactly 5
  (line 48, `ol li` count 5); terms clause-1 heading "Booking and slot
  confirmation" / "预订与名额确认" unchanged. EN bodies verified zero CJK.
- tests/m5-policies-publish.spec.mjs: snapshots v1Before/v1After at runtime and
  publishes a fictional v2 — unaffected by v1 content (compares v1 to itself).
- Demo notice banner KEPT (go-live pending, Iris final wording per #21). The
  `.policy-notice` assertion still passes.

## Coordination flag (NOT resolved here)

- #5 locked `trip_deposits.due_date` (absolute dates). PORTAL-V2-SIBLING-NOTE
  describes #42 building `trip_deposits` with `due_days`. These conflict — the
  schema must be reconciled to ONE column before either build lands. Jeff to
  confirm; do not create the table twice.

## Status

- No commit (no Jeff go). Shared 3100 not rebuilt. Jeff reviews at 3100.
- Stale pre-existing wording left as-is (out of scope): terms clause 5 Okim
  Points still describes the pre-#29/#30 model ("usable only after the trip
  completes", "reversed on refunds"). Flag for a separate points-policy pass.