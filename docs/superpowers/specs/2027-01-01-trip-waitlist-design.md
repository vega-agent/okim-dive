# Three days to book a reopened seat

Finding 17 · 1 January 2027 · Local implementation

## Decision

Jeff chose exclusive access in waiting-list order. When a seat opens, the first diver gets 72 hours to book. Iris or a listed instructor shares a private link directly. Sharing it later leaves less time. A decline or expiry passes the seat to the next diver immediately. Once the queue runs out, anyone can book. Completing checkout starts the existing payment process. An actual booking never expires under this rule.

## Workflow

- The full-trip form keeps its follow-up consent. One place in the queue per email and trip. Acknowledging a request keeps it on that trip. Show older handled requests for context without silently putting people back in line.
- A cancelled place or new capacity on a bookable trip starts priority. Give distinct open seats to distinct people. Extra seats remain available. No operator timer, new payment hold, background worker or automated message.
- Compute the current turn from recorded openings and changes, including several elapsed windows between visits. Ordinary sales restrictions still apply. Record outreach separately from giving up a turn. Keep a clear outcome and contact history for instructors.
- Use the usual booking form with a private invitation and matching email. Keep identity and contact details out of public views, secrets out of request URLs and logs. Recheck the turn under the same trip lock as the booking. A stale page cannot take someone's seat. Successful retries return the original booking.

## Acceptance

Rehearse a full trip, two waiting divers, acknowledgement, reopening, public refusal, manual outreach, decline, expiry and booking. Verify an untouched queue advances with the clock, replay and concurrency are safe, and public booking returns after the last turn. Inspect English and Simplified Chinese on phone and desktop. Release, live delivery and Iris's walkthrough remain separate.

## Operational details

The existing trip sales cutoff still applies. If a place disappears because capacity falls or the departure is unpublished, the affected link stops working. The diver keeps their order. A new opening needs a fresh link. Closing the whole departure ends priority.

Previously handled requests stay in history. Earlier open requests with consent join on the next recorded opening. Review any existing spare places with Iris before rollout. The app has no reliable date for earlier openings.

The trip transaction records allocation changes and outcomes in the audit log. The app uses those timestamps to determine the current turn even after days without a visit. Keep the audit history together with enquiries and bookings during recovery. The private link is specific to a diver's turn. A guest must enter the matching address. As with ordinary guest checkout, this does not verify ownership of a mailbox.
