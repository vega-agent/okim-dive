# Trip publication and withdrawal

For [finding 16](../../reports/2026-12-30-launch-readiness.md#p1--before-public-launch), Jeff chose automatic removal from public view when an instructor cancels or completes the whole trip. Keep bookings, payment history, guest records, documents, points and the instructor's trip history. Keep existing rules for cancellations and refunds. There is no public archive or new cleanup task for Iris.

## Public behaviour

- Withdraw the listing as part of the same successful transaction. If closing fails, leave visibility intact. Apply the same public visibility rule to older records without rewriting their data or publishing anything. A cancelled or completed departure must not be reopened or offered as current. Keep drafts private. An individual diver completing or cancelling does not withdraw the departure.
- Public trips, detail, checkout, contact choices, new enquiries, sign-in returns and fresh link previews must agree. Old links should give a short English or Simplified Chinese unavailable message and a link to the current trips. Use the same response as for an unavailable slug. Expose no trip details, offer, social card or booking controls. Keep the unavailable status code and no-index behaviour. Preserve the existing invitation fallback to My Okim.
- Open and full departures retain booking and waitlist rules. Departed trips stay visible with booking closed. Preserve published Tioman enquiry listings. Keep authenticated access independent of public availability. Cached third-party previews cannot be recalled.

## Instructor edits

Keep drafts editable one language at a time. To publish or save changes to a live scheduled departure, validate the resulting record inside the transaction against the existing publish requirements, including both languages and payment schedule. Show actionable errors in the current interface language. A rejected edit must leave the published trip, deposits and audit intact. The instructor can correct missing fields or use **Unpublish** in the trip settings. This hides a listing and leaves the trip active for its existing divers. Reserve **Close trip** for completion.

Use the revision the instructor actually opened for settings, content and launch changes. Reject stale or missing revisions. Do not let an obsolete form overwrite another instructor's save. Avoid the same-millisecond revision collision. Require instructors to save changes before publishing so the displayed price and dates match what will go live. Warn before discarding changes on **Unpublish** or **Back to draft**.

Don't let completed or cancelled trips be republished or their history silently changed. Keep duplicate-as-draft available. Preserve instructor permissions, existing on-demand behaviour and all unrelated financial, calendar and date-decision guards.
