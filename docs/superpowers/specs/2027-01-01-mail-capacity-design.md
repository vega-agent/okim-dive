# Dedicated Brevo delivery for Okim Dive

1 January 2027 · Finding 19 · Local design

## Provider decision

Jeff chose Brevo exclusively for Okim Dive and reserved Resend for other projects. Keep the existing transactions, verified sign-in, invitations and manual forwarding by Iris. Change the app locally only. Never use Resend as a fallback. A missing key or sender must keep delivery unavailable. Already issued Okim sign-in links must remain usable until they expire.

## Technical choices for the pilot

- Use [Brevo transactional email](https://developers.brevo.com/reference/send-transac-email) for all six paths. Accept success only with a message identifier. Never infer inbox delivery. Preserve existing bilingual messages, privacy checks, token lifetime and the suppression guard. Use a dedicated Brevo key and sender. Keep provider errors, credentials, links and addresses out of diagnostics.
- Keep the existing 30 invitations and verifications per rolling hour and per-address abuse controls. Allow listed instructors up to five additional sign-in attempts per hour across the team, identified on the server. Count all types toward a conservative rolling 24-hour ceiling of 300 attempts, reserving the last five for instructor sign-in. These are application safeguards, not a guarantee of delivery. [Brevo Free](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) can queue overflow beyond a sign-in link's lifetime. Never queue sign-ins in Okim. Email failures must not undo or repeat a booking or payment.
- [Brevo's published duplicate protection](https://developers.brevo.com/changelog/2021/11/10) lasts 15 minutes. Use a conservative rule for interrupted and ambiguous sends. Require a delivery check before retrying an uncertain message. No automatic takeover of a stalled send. Where there is no proof of the original provider, payload and safe retry interval, stop for manual review. Never replay a prior provider's uncertain send through Brevo. Keep the existing protection for payment corrections, access checks and verified guest addresses. Keep ordinary explicit new sends distinct from uncertain retries.
- No schema changes or live account setup. Confirm sender authentication, tracking and branding, actual quota, link delivery and the intended forwarding address separately before release. No other project or its credentials are in scope.

## Acceptance

Observe mocked single-recipient requests, rejection, malformed response and timeout. Rehearse 15 invitations plus 15 verifications followed by instructor sign-in, a nearly full day across all mail types, expired and interrupted attempts, concurrent requests, and successful recovery without re-recording money. Inspect instructor guidance on phone and desktop in both languages. Keep release gates closed.
