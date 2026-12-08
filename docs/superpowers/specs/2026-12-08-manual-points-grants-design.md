# Award points to My Okim members

The owner approved the Portal → Divers workflow on 8 December 2026. This design records how the points will behave for members and Iris.

## Iris’s workflow

One **Award points** button opens a portal dialog. A search field filters a scrollable checkbox list of verified members by name or email. Each row shows both. The selected count stays visible. Searching, scrolling or loading more members preserves the selection by customer ID. Iris can review and remove selected members even when the current search hides them.

Below the list, Iris enters a positive whole number of points per member, an expiry date and a reason. These three values apply to everyone selected. Show the total and label the action with the amount per member and the recipient count. Awarding 100 points to three members gives each member 100 points. On success the dialog confirms three recipients and 300 points awarded. A different amount, expiry or reason starts a separate grant.

Use the existing portal dialog, keyboard and locale conventions. Keep the controls reachable on a narrow or short screen and show one language at a time. Guest roster entries continue to use the existing registration invitation.

## Points and access

- Only the verified Iris owner can search this member picker or submit a grant. Reuse the directory’s eligible-member rules for both operations. Search the eligible membership beyond the current directory page with bounded, batched reads. Confirm every selected account is still eligible in the award transaction.
- Create one identifiable manual award per member in the points ledger. Record who awarded it, when, the reason, the expiry and which awards were submitted together. Preserve the origin of awards without creating a booking or changing any historical payment, completion or reward.
- Award the full selection in one transaction. A duplicate submission, including a retry after an uncertain response, returns the original outcome once. If a selected member has become ineligible, identify the affected selection to Iris and allow her to revise it before retrying. A failed batch credits zero members.
- Members can immediately see and redeem their own points under the existing redemption rules. Unspent points expire. Redemption records the source award so existing cancellation restoration can follow the same remaining-validity rule. Keep legacy earnings, guest claims, reversals and restored points working. This workflow sends no email.

## Approved defaults for the local build

- The selected expiry date is the **last spendable day in Malaysia**. Today is valid and a past date is rejected. Store the first instant of the following Malaysia day as the exclusive cutoff. Display the date Iris chose in My Okim and the portal.
- The reason is an **internal note for Iris**. My Okim shows the manual award, points, award date and expiry. Other members’ names, the batch size and the internal note stay private.

## Approaches considered

The selected group dialog supports individual exceptions and several members receiving the same award. A button on every diver row adds clutter and requires Iris to repeat the action for each recipient. Starting from a booking works for a single trip but excludes exceptions for older dives absent from the system. Awarding points before registration introduces a guest claim workflow. The selected design uses verified member accounts.

## Acceptance

Verify that searching across directory pages preserves selections and that a second click or simultaneous retry credits each member once. Test an ineligible member, an unauthorised caller, points displayed and redeemed, unused points at the expiry boundary, and restoration after a qualifying cancellation. Check that the member-facing response omits the internal reason and other recipients. Exercise English and Simplified Chinese on desktop and mobile using disposable PostgreSQL and suppressed email. Keep port 3100 free. Hosted migrations, commits, pushes and deployments require separate approval.
