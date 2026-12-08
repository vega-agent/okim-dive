# Tioman organiser roster link

Owner approved the local build on 8 December 2026. [Agreed booking workflow](../../plans/TIOMAN-WORKFLOW-AUDIT.md#organiser-roster-link)

## Booking from Iris’s and the organiser’s perspective

1. After agreeing an activity on WhatsApp, Iris opens the enquiry or starts a direct booking. She can create a class or add a group to an existing class. She checks instructor and shop availability, sets the group’s headcount, quote and hold deadline, and records the organiser’s contact details. A class shared by two groups has two separate rosters.
2. Iris allocates the agreed places and sends the organiser a private link on WhatsApp. All allocated places count against availability immediately, including places awaiting names. Iris can prefill details she already knows. She can also continue entering a complete booking herself.
3. The organiser opens the link without a My Okim account. They see their agreed activity, dates and places. They enter or confirm a name and individual email for each open place. They submit once for the whole group. The portal immediately shows Iris the saved roster. The organiser sees confirmation and can contact Iris for corrections.
4. Only Iris can correct a submitted entry. When Iris approves an extra place she issues one replacement link for the whole group. That action closes the old link immediately. A replacement retains the group’s existing details and locks previously submitted entries. Another organiser always receives a separate link.

## Approaches considered

The owner chose to reserve agreed places when Iris allocates them. A quote-only link would collect names but could leave the organiser with fewer places than agreed. Automatically returning overdue places to the class would let someone else take them before Iris checks for a late transfer. Retain Iris’s existing decision to extend or release an overdue hold.

The owner chose direct roster submission. Having Iris approve the same names a second time would add work after she has already agreed the headcount and terms. Iris still handles subsequent corrections, cash and completion.

## Proposed implementation decisions

- Use the existing Tioman party as the group boundary. Give each link access to one party. An unguessable, revocable link grants the holder access to that group’s pending roster. Iris shares it privately. Public responses omit every other group’s names, emails and booking details. Keep link secrets out of logs and analytics, disable indexing and shared caching, and send no referrer from the roster page.
- Track each unnamed place with its agreed fee and deposit separately from billable participants. Creating, joining or enlarging a party must count active named divers and reserved unnamed places exactly once under the same lock. Apply the existing class capacity, shop, instructor, private-group consent and course-pricing checks. A manually released place becomes available again.
- Link issuance represents an allocation. Offer the link once Iris confirms the group’s places with the shop. For an overdue shop hold, keep the places allocated pending Iris’s decision and pause new roster submissions until she extends the hold. Releasing a hold closes its link. Replacing a lost link for the same headcount keeps the same places.
- If a date or shop change clears the shop confirmation, pause roster entry until Iris confirms the new arrangements and shares a replacement. If a group shrinks, Iris can remove unnamed places and issue a replacement for the revised count. Withdrawing a named diver follows the existing withdrawal process so their allocations and receipts retain the original participant ID. Iris can release unused places separately even if other members have already paid.
- If three divers have already paid and Iris grants a fourth place, the new place has its own shop hold and deadline. Extending or releasing that hold affects only the fourth place, including after its diver submits a name. Payment and withdrawal checks apply to that diver once named. Preserve the three original bookings and their money throughout.
- Prefill can come from Iris before sharing. The proposed first version saves organiser entries together on a successful submission. Opening the link or typing a name does not save a partial roster. When Iris issues a replacement, carry over all details already saved. Once submitted, show a receipt of submission without reopenable edit fields. A replacement for an enlarged group shows the existing divers read-only and collects the additional entries.
- Resolve the group, editable places, quote and current link on the server. Save all submitted entries together or none. A repeated successful submission acknowledges the original result. A replaced or released link cannot submit from an old browser tab. A duplicate email across groups should direct the organiser to Iris without identifying the other diver or group.
- Iris can correct a participant’s details in the portal while preserving their participant ID. Retain issued financial documents, existing account ownership and the current points-claim correction rules. Keep a record of who changed the roster. Apply existing withdrawal, settlement and attendance rules to any later change in group size or identity. An organiser submission alone does not record a payment, issue a document, create an account or award points.

## Local acceptance checks

- In a class of five, give one organiser three places and another two. Both can open their own link before submitting names. A further allocation is refused. Each submission fills only the allotted places and leaves the class total at five.
- In a class with room for four, allocate three, submit three and approve a fourth. The replacement shows three locked entries and one empty place. The old link cannot read or write the roster, even from a previously open page. Repeating submission creates one additional participant.
- With the first three deposits verified, extend and then release the unpaid fourth place. Check the class has exactly one free place and all three original divers retain their bookings, payment allocations and receipts.
- Exercise prefill, invalid and duplicate emails, simultaneous attempts to take the final place, release, overdue hold, extension and a correction by Iris. Verify isolation on reads and writes, including when two groups share a class. Verify the existing manual booking path and enquiry conversion.
- Confirm legacy bookings keep their original capacity, participant IDs, document history and payment allocations. Rehearse any migration on disposable PostgreSQL with suppressed email. Check English and Simplified Chinese at desktop and mobile widths. Keep port 3100 available.

The design covers the local build. Hosted migrations, real sends, hosted test records, commits, pushes and deployments require separate owner approval.
