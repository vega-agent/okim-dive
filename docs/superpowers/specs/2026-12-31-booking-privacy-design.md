# Scheduled booking privacy and contact details

[Finding 07](../../reports/2026-12-30-launch-readiness.md#07--the-collection-and-participation-rules-are-unfinished) · local engineering only · [MVP decisions](../../design/MVP-SPEC.md#9-eligibility-and-safety-locked)

Guests and signed-in members need to see what Okim collects before submitting details. Keep the approved refund and terms review and the separate deposit acknowledgement. Present the exact current privacy text in the selected language in checkout. Ask for a distinct, initially unchecked choice to allow use of the submitted details for the booking. Closing the notice, navigating back or accepting the other documents cannot supply this choice.

Use the existing versioned documents and booking acceptance event. A generic link could show newer wording than the diver saw. A new table would duplicate the existing record. Verify the displayed version in the booking transaction and retain a reference, time and language with the booking. Preserve prior records without inferring acceptance. Keep sensitive details out of the audit payload, links and messages. Only one booking and invoice can result from a matching retry.

Reject malformed or future calendar dates. Screen emergency numbers for plausible dialling characters and length while accepting common international formatting. This cannot verify reachability. Retain the existing insurance and medical declaration checks. The software must not decide fitness, minimum age or guardian requirements.

Review enquiry, registration and organiser handoffs separately. Consent from a guest cannot be inferred from an enquiry, account verification or an organiser entering a name. The existing notice, its coverage, retention and delivery languages need human review before live use. No publishing, new policy wording, operational rules or real personal data are authorized here.

## What each action establishes

| Action | Evidence available to Iris | Limit |
|---|---|---|
| [Scheduled checkout](../../../src/lib/booking-reservation.ts) | The booking identifies the version, language and time. The acceptance event records the same choice. Use [policy history](../../../src/components/policy-editor.tsx) to read that version in the original language. | Preserve older bookings as recorded. A missing acceptance stays unknown. |
| [Contact](../../../src/lib/contact-action.ts) and [waitlist](../../../src/lib/seamless-actions.ts) | The sender agrees to follow-up. The enquiry keeps the contact details and time of that choice. | The choice applies only to that enquiry or waitlist request. |
| [My Okim registration](../../../src/lib/registration-verification.ts) | The invitee verifies an address to join. | Verification establishes access to the mailbox. A later booking requires its own choice. |
| [Tioman organiser roster](../../../src/lib/tioman-public-roster.ts) | An organiser supplies names and addresses for the group. | The individual divers have made no declaration through this step. Confirm what the organiser can see and how each diver receives the notice before using real details. |

The last two paths retain their existing behaviour. The wording and delivery of any additional notice for them remain open. Iris owns participation decisions and checks that emergency contacts can actually be reached.
