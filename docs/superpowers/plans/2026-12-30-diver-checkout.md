# Diver checkout implementation plan

**Goal** — Reduce guest navigation from five actions to four while keeping one checkout sequence across devices.

**Design** — The approved Phase 2 audit flow uses the existing watercolour, white booking surface and serif headings. Guests start on their details. Members can sign in or use saved data. Equipment precedes the payment schedule and acknowledgements in reading order. The existing Phase 1 result stays separate.

| Phone | Desktop |
| --- | --- |
| Trip, price, optional sign-in and invitation | Same header |
| Personal and diving details, then emergency contact | Related fields in pairs on the left |
| All 12 items with Bring and Rent controls, inline sizes and one note | Same items in two columns below details |
| Payment schedule, terms, acknowledgements and submit | Review and submission in the right column |
| Booking received and payment instructions | Same result |

**Scope** — Next.js, React, CSS and isolated Playwright. Refer to MVP-SPEC guest reservations and DESIGN-SYSTEM sections 13–14. No changes to pricing, authenticated access, profile records, real email, reservation rules, deployments or Tioman enquiries.

- [x] Extend tests/tioman/booking-feedback.spec.ts for direct entry, optional sign-in, equipment choices, validation, bilingual layouts and first receipt. Confirm failure on the previous build.
- [x] Change booking-wizard.tsx and redesign.css to render one checkout form. Keep sign-in and invitations separate. Preserve all existing declarations.
- [x] Add a checkout-only equipment component. Submit the existing Equipment structure. Preserve custom choices across mode switches and browser history. Test the submitted record.
- [x] Align affected booking tests, check form recovery, run isolated Playwright, lint, TypeScript, build and review paired screenshots before updating status.

## Review record

- The baseline lacked immediate guest details and the three equipment options. Both checks failed before implementation.
- A visual check showed the email field underneath mobile navigation at 390px. Reducing the checkout banner moved its bottom from 827px to 661px on an 844px viewport.
- Independent review found two failures. An invalid size survived a switch to Bring all, and item selections disappeared after switching modes and navigating Back. Regression tests reproduced both. The updated checkout keeps the editable plan in the existing in-memory draft, validates visible shoe sizes and strips inactive sizing from the reservation.
- The earlier collapsed version measured 2,361px for Bring all and 2,903px for Rent all on a sample 390px English guest form, down from 3,239px and 3,467px. Those measurements predate the full equipment list.
- **Equipment review, 30 December.** Jeff requested direct access to every item and fewer taps. All 12 rows stay visible. Choose Bring or Rent in one tap, tap again to clear one item, or use Bring all, Rent all or Remove all. Restore choices brings back the previous mix after a bulk change, including after Back. Size and shoe-unit dropdowns still appear for relevant rentals.
- **Compact checklist.** Jeff asked to remove the repeated action labels and shrink the bulk controls. Each set of items shares two headings that stay visible while scrolling. Each checkmark retains its full action and item name for screen readers. Bulk actions sit on one line. On the 390px English guest form, the untouched section went from 802px to 656px tall.
- **Equipment switches approved, 30 December.** Each row now has a single pill. Tap the left half for Bring or the right half for Rent. Tapping the selected half again returns the marker to the centre dash for an unneeded item. The shared headings, compact bulk actions and two accessible button names per item remain. The marker slides for 160ms unless the browser requests reduced motion.
- **Inline sizes and note.** Wetsuit and BCD selectors appear in their rental rows. Fins and boots share one size and unit, which follow the first rented pair. The checkout combines the two saved profile notes in one editable field. Bookings store the result in `otherNote` with an empty `fitNote`. Its 401-character limit accommodates two 200-character profile notes and a line break. Profile limits and stored profiles stay unchanged. At 1280px the booking card grew from 1080px to 1203px. For Rent all, the equipment section shrank from 922px to 621px at 1280px and from 1283px to 988px at 390px.
- The local rehearsal database lacked the first verification trigger in the December 3 rewards migration. Guest points failed there after checkout. An empty temporary database with the repository trigger restored all four guest claim journeys. No shared schema changes were made.
- The final isolated build passed 33 booking, history, enquiry, catalogue and rewards checks. One of four invitation tests targeted the guest name field during navigation. After waiting for the invitation route and trip, all four invitation tests passed. Lint, TypeScript and whitespace checks passed. The temporary database was stopped after checking for leftover bookings, trips, users, enquiries, policies and points. No physical device or live email was used.

## Checkout verification

**Equipment verification** — The initial 390px check found zero visible item buttons. The revised form passed 29 isolated booking, history, enquiry and guest claim checks. All 12 guest and member submissions passed again after the final column and hint changes. All 45 tables matched their original fingerprints. In Chromium, the equipment link, keyboard focus, touch targets and language switch passed at 320, 390, 639, 640, 844, 968, 969 and 1280px. Lint, TypeScript and the isolated production build passed.

**Compact checklist verification** — All 17 isolated booking and claim checks passed, including all four overseas guest journeys. All 45 table fingerprints matched after cleanup. On the rebuilt local preview, the shared headings stayed aligned at the same eight widths, switching languages preserved the selection and keyboard focus stayed visible in both directions. Lint, TypeScript and the isolated production build passed.

**Pill trial verification** — All 17 checks passed again with assertions for the three marker positions, and all 45 table fingerprints matched after cleanup. Chromium passed the eight-width layout and keyboard checks with immediate updates under reduced motion. WebKit passed tap, clear, bulk action, restore and language checks at 390 and 1280px. Lint, TypeScript and the isolated production build passed.

**Desktop review and inline sizes** — On desktops at least 969px wide and 640px high, the payment review stays alongside the form as the diver scrolls. Chromium verified the rental list and language switch at 12 widths from 320 to 1920px, plus keyboard focus and policy access on phone and desktop. WebKit verified footwear size transfer, note retention, language changes and restoring choices at 320, 390 and 1280px. The guest and member booking checks covered both 200-character profile notes, the combined booking note, conditional sizing, draft recovery and unchanged profiles.

**Policy review approved, 30 December 2026.** Jeff approved the local popup design, checkbox behaviour and use of Okim Dive in disclaimers. The [policy button](http://localhost:3100/book/reef#booking-policies) and unchecked consent box open the same dialog. The diver sees the refund policy and booking terms in sequence and explicitly accepts both. A dismissal leaves the previous choice intact. Deposit acknowledgement remains separate. The interface shows both documents without claiming to verify that someone read them.

**Wording and versions.** Booking, profile, equipment and related disclaimers now name Okim Dive. Personal introductions, invitations and direct messages retain their authors. The clean-demo seed contains revised English and Simplified Chinese drafts. The disposable port 55437 preview uses separate local v2 drafts for refund, terms and privacy and retains v1. No hosted versions changed. Publication requires separate approval and new versions. Public effective dates use the same UTC calendar day as the portal.

**Policy verification.** Eighteen isolated production-build checks passed with mail disabled, including the saved policy IDs and acceptance timestamp, cancellation, keyboard focus, browser Back, profile notices and all four overseas claim journeys. All 45 rehearsal tables matched their baseline after cleanup. Chromium and WebKit covered phone and desktop layouts. Chromium verified the one-time document animation and reduced motion. Lint, TypeScript and the isolated production build passed.

**Owner acceptance, 30 December 2026.** Jeff approved the equipment section, including the Bring and Rent switches, inline rental sizes, shared note and bulk controls. He confirmed an end-to-end booking on a physical phone and completion of the final code review for Phases 1 and 2. Real email delivery remains unverified. Jeff authorised a local commit for both phases. Pushes, deployments, hosted changes and real emails require separate approval.

**Local preview.** Use the [local booking form](http://localhost:3100/book/reef) or [equipment section](http://localhost:3100/book/reef#equipment) while the private rehearsal is running. The earlier Phase 1 and Phase 2 screenshot comparisons predate the new controls. Preserve port 3100.
