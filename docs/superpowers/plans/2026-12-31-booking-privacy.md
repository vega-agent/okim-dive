# Booking privacy implementation plan

**Goal** — Record the privacy choice for each new scheduled booking and reject unusable date or phone input before reserving a seat.

**Spec** — [Technical scope](../specs/2026-12-31-booking-privacy-design.md) and the [launch record](../../reports/2026-12-30-launch-readiness.md).

**Architecture** — Next.js form and server action, Drizzle reservation transaction, current bilingual policy rows and append-only booking acceptance audit.

## Global constraints

- Keep the existing dirty checkout at feature/mobile-first 16bf32d and port 3100. No staging, commits, hosted access, mail delivery, schema changes, policy publishing or migration replay.
- Use TIOMAN_REHEARSAL=migrated on loopback 55433, synthetic IDs, suppressed mail and one runner. Verify cleanup against all 45 table counts and fingerprints and preserve trigger checks.
- Preserve guest access, account binding, two-step refund and terms review, deposit acknowledgement, trip-specific insurance, medical self-declaration and retry behaviour. Use the existing English and Simplified Chinese design. Do not assign an age limit or make a guardian or medical decision.

## Review focus

Reject stale and missing documents. Do not replay stale consent into a new operation. Replaying a completed operation must not create new records. Keep the exact accepted policy recoverable after a later publication. Protect contact and declaration details.

---

### Task 1 — Enforce valid input and record acceptance

**Files** — src/lib/booking-actions.ts, booking-reservation.ts, shared validation, tests/financial-workflow-db/booking-privacy.cjs and direct reservation fixtures.

- [x] Reproduce missing, refused or stale privacy consent, impossible and future dates, and unusable emergency numbers using guarded database tests. Check guest and member calls including direct reservation paths. Prove rejection leaves no reservation, invoice, stages, acceptance or mail.
- [x] Require accept_privacy=on and privacy_version_id for a new booking. Validate the untruncated input on the server. Share calendar and phone validation with checkout. Reject repeated or malformed values. Use the existing calendar convention. Allow common phone formatting. Preserve insurance and medical guards. Keep old data unchanged.
- [x] Bind evidence to the operation fingerprint, check the current complete policy inside the transaction, and capture ID, locale and time with the existing acceptance event. Provide a specific stale result for changed policies. Test retrieval after a newer version, matching retry and changed intent, plus rollback. Adapt direct fixtures, never run hosted suites.

### Task 2 — Make the privacy choice and past acceptance visible

**Files** — app/(site)/book/[tripSlug]/page.tsx, src/components/booking-wizard.tsx, booking-policy.tsx, Portal declarations, affected local styles, tests/support/accept-booking-policy.mjs and affected booking journeys.

- [x] Add failing isolated browser cases for guest and member privacy review, refusal, changed version, invalid details, personal-data isolation, closing and restoring a draft. Use English and Simplified Chinese at 390 and 1280 px. Keep narrow layout checks.
- [x] Offer the exact current privacy text near data entry, with an independent required checkbox. Preserve existing review behaviour. Block stale or missing wording with a clear recovery path. Explain invalid fields in the selected language. Reset consent on a change of policy or identity. Make the original privacy version and acceptance time retrievable by Iris, including after a policy change. Never infer historical acceptance.
- [x] Update checkout fixtures and helpers. Verify focus, navigation, contact details, unchanged equipment and successful checkouts, and inspect rendered screenshots. Verify the new input never leaks into guest messages or public pages. Check the status of other data collection paths in the launch record.

### Task 3 — Protect the separate enquiry and waitlist choices

**Files** — src/lib/contact-action.ts, src/lib/seamless-actions.ts and tests/financial-workflow-db/enquiry-consent.cjs.

- [x] Reproduce submission of both a checked and a refused value for the same consent field. Reject missing, refused, duplicate or malformed consent before insert. Preserve the normal checkbox contract and record consentAt for valid requests.
- [x] Replace the redundant waitlist email in new interest_registered audit metadata with a reference to the enquiry. Preserve the existing action and trip reference. Check that the contact email is still available to Iris through the enquiry and that the audit contains no submitted names, email addresses, phone numbers or messages. Do not rewrite old events.
- [x] Verify these choices remain specific to follow-up and create no booking acceptance. Check that registration verification and organiser submissions are never treated as a diver's privacy consent. Do not invent additional consent claims or publish policy text.

## Local checks

Run the guarded database tests and a production-mode copy of the browser journeys. Run payment unit tests, lint, TypeScript, an isolated production build and whitespace checks. Compare all table fingerprints, confirm port 3100 and record remaining limitations.

### Reproduction

Use the [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) only. Run the following commands separately from the repository root. The browser harness supplies its own temporary build, session, mail suppression and loopback port. The isolated production build uses a temporary copy of the application and dependency link with no environment files.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/{booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal}.cjs
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs booking-feedback.spec.ts member-identity.spec.ts public-booking.spec.ts public-catalogue.spec.mjs overseas-guest.spec.ts registration-invitations.spec.ts organiser-roster.spec.ts history-draft.spec.mjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### What the checks exercise

- **Server** — Missing or conflicting consent, unavailable wording, wrong versions, concurrent publication, invalid phone or calendar input, exact retry after publication, one invoice and rollback after a failed insert. Compare the historical reference with the versioned document and the time with the acceptance event.
- **Browser** — Guest and member, English and Simplified Chinese. Refusing or closing the notice cannot tick consent. A change of diver clears personal declarations. A policy replacement clears consent. If wording becomes unavailable, the latest unexpired contact and equipment draft survives recovery. A previous booking with no privacy evidence stays incomplete. Before JavaScript starts, the form uses POST to keep details out of the URL.
- **Handoffs** — Separate follow-up permission on enquiries, one enquiry reference in new waitlist events, no historical edits. Check registration access, invitation expiry and roster submission separately.
- **Limits** — A simulated persisted page event exercises the browser cache handler. Physical-device behaviour, assistive technology, real delivery, hosted privileges and restoration need separate checks. No policy, eligibility rule or release was approved by these tests.

### 1 January 2027 evidence

After final review the isolated production copy passed all 55 project browser cases above. Two additional checks ran the Portal and My Okim English text scans from the M6 tests with guarded local sessions. The original M6 sign-in and database setup uses hosted credentials and was excluded. Browser run `014b83e7-d648-4436-8d7e-83261899cc8b` included inspection of English and Simplified Chinese at 390 and 1280 px plus narrow checkout checks at 320 px.

All 56 payment unit tests passed. A focused enquiry test ended during the first combined database run. All 181 database checks passed again in a single serial run after Chromium exited. A fresh serial run on the reviewed changes also passed all 181. Synthetic fixture roots `privacy-909edb57-f260-4666-b16d-3d6523d01b29` and `enquiry-d6b8f31d-5c16-49c3-8d4f-91946eb6355c` rolled back. All 45 tables matched original counts and ordered row fingerprints after each integrated run, with 11 triggers enabled. Port 3100 retained the same process. Lint, TypeScript, whitespace checks and the isolated production build passed.

**Review fixes.** Changing the optional sign-in address had also changed an untouched booking address while the earlier declarations stayed checked. The two addresses now stay separate. The browser checks also cover pre-JavaScript POST on contact and first-time member setup, separate error descriptions for blank dates and phones, and incomplete acceptance when a language is missing or invalid. After a newer version was published, the database test recovered the original wording in the accepted language for both test cases. All five findings passed independent re-review.
