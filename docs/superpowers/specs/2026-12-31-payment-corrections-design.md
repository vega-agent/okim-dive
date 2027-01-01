# Correct a recorded payment

31 December 2026 · [Launch finding 04](../../reports/2026-12-30-launch-readiness.md#local-repair-record) · [Approved for local implementation and testing](../plans/2026-12-31-payment-corrections.md)

**Decision from Jeff.** Iris owns all operational decisions, including exceptions. She can correct a payment herself. No CTO approval step. Jeff handles technical work. Approval covers local implementation and testing only.

## Approaches

Requiring Jeff to approve every correction would delay routine work. Requiring him only for exceptions would still make him an operational approver. Jeff chose Iris for both. Use the existing verified Iris account for correction access and enforce it on the server. Other instructors gain no correction rights by default.

## What Iris does

In **Portal → Money**, open the original receipt and choose **Correct payment**. Check the bank entry and intended booking or participant split. Enter the corrected facts and a private reason. Show the effect on everyone involved before Iris confirms once.

| Mistake | Result |
|---|---|
| RM500 credited to Amy instead of Ben | Amy returns to RM0 received, Ben receives RM500. Total received stays RM500. |
| RM500 entered for an RM450 credit | Count RM450 once. Recalculate the remaining balance. No RM50 refund. |
| Wrong date | Correct the bank date. Keep the time the payment was recorded. |
| Same transfer recorded twice | Link the duplicate to the surviving receipt and remove only the duplicate from totals. |

Reserve **Record refund** for money actually returned. Keep screenshots outside the app. A disputed payer, a genuine bank overpayment or an unknown destination needs Iris to reconcile the evidence first.

## Proposed first release

Allow corrections on active bookings before departure or the activity starts. Keep moves within one scheduled departure and currency or one Tioman activity. Require a current receipt, bank evidence, eligible recipients and balances that reconcile exactly. Reject stale previews, future bank dates, excess allocations and missing evidence.

- **Overseas.** Reapply corrected receipts in original recording order to the earliest unpaid stages on both bookings. Preserve each booking’s own discount and conversion terms. Recalculate deposit confirmation, remaining amounts, refundable portions and briefing access. Falling below deposit 1 returns the booking to awaiting deposit and retains the reserved place. An erroneous first payment alone must no longer block an otherwise eligible redemption.
- **Tioman.** Keep the payer and one current receipt for the full transfer. Require the revised split to add up. Show every affected participant’s balance. Recheck shop availability, holds, capacity, deposit qualification, protection for settled fees, group prices and the bank date used for settlement by the start day. Never infer a withdrawal or silently change someone else’s agreed fee.
- **Exceptions stay with Iris.** If the change affects issued rewards, participation, a completed or cancelled booking, an actual refund, a protected fee, or another diver’s agreed price, show the conflict and stop automatic posting. Iris reconciles the affected documents, cash and points. Preserve existing invoices, refund history, claim deadlines and expiry. A case outside the supported rules stays unresolved until a safe adjustment is available. No blind override or manual ledger edits. This first release alone cannot clear finding 04 for those cases.

Two proposed safeguards need Iris’s operational check during rehearsal. If moving a receipt would put a payment before an existing points redemption, flag the conflict and leave both bookings unchanged. If a Tioman diver loses deposit coverage, retain the place under the existing shop hold only. An expired hold returns to overdue review for Iris to extend or release. Where no hold applies, require Iris to reconfirm availability with the shop before saving a change to secured places.

## Records and receipts

Append a linked correction with actor, time, reason, evidence reference, original and revised facts and allocations. Keep original records and receipt snapshots intact. In one transaction lock affected records, recheck versions, save the correction and any replacement receipts, and queue the required forwarding copies. A repeated request returns the same outcome. A failed transaction changes nothing.

Use the current corrected entries for balances, future refunds, completion and rewards. Award nothing at correction time. At eligible completion use corrected net cash per payment or allocation and keep fixed course awards unchanged.

Mark superseded receipts in Iris’s history, including later receipts whose allocations or running totals changed. Issue replacements as needed. Stop obsolete sends and retries. Block correction while delivery is in flight. Restrict old links to a neutral withdrawal notice for the previous recipient. Only the proper booking holder or Tioman payer can see the replacement in My Okim. Keep guest forwarding through Iris. Show her which copies may already have been shared so she can contact recipients privately. A mail failure must never invite recording the money again.

## Prevent repeat entry

Check for the same bank credit across both workflows, including when Iris changes the diver. A booking ID, free-text reference or matching date and amount alone cannot prove identity. Where the receiving bank provides a unique transaction ID, allow only one current credit per receiving account and ID. Keep that evidence private and separate from the payer-facing reference.

For missing IDs or older receipts, show possible matches. Iris can link an existing receipt to a specific statement entry. For genuine equal payments she must verify two separate credits and record how to locate each, such as the statement period and line number. If she cannot distinguish the entries, leave the totals unchanged. After an uncertain response show the saved receipt or ask Iris to check the bank and history first.

## Verification before use

Rehearse the four examples, a sponsor paying for several divers, two genuine equal transfers, changed group pricing, a later instalment, a real refund after correction, concurrent retries, stale forms and mail failure. Verify old links with two accounts. Compare bank totals, Portal, My Okim, documents and points through completion. Check blocked cases change nothing. Use synthetic data only on the migrated rehearsal at port 55433 with mail disabled. Preserve port 3100. Iris verifies the workflow before real use.

The builder can choose the additive storage layout and query structure. Preserve the existing immutability and reconciliation checks. Schema changes, release and live service actions remain separate from this proposal.
