# Okim Dive launch readiness

30 December 2026 · Malaysia time · `feature/mobile-first` · local HEAD `16bf32d` plus working tree

The findings below describe the audit baseline. See the [local repair record](#local-repair-record) for subsequent changes and remaining checks.

**Decision — keep real bookings closed.** Iris can rehearse privately with synthetic data. Do not take a deposit, collect a real diver’s declarations or use the current hosted Preview for customer records. In local tests, saving a profile changed a diver’s recorded qualifications, entering the same payment again settled an unpaid balance, and a guest booking linked to a verified member with a different name. No real customer harm was observed.

**26 findings** · 12 P0 · 8 P1 · 5 P2 · 1 P3. These include operating decisions and missing release evidence as well as software defects.

The first milestone is one correct, recoverable booking handled by Iris from enquiry through settlement, paperwork and a possible cancellation. A passing build and the approved phone checkout cover only part of that job.

| Use | Decision today | What changes the decision |
|---|---|---|
| Iris testing privately | **Go locally with synthetic data. Hold hosted acceptance.** | Use port 3100 for browsing. Use the migrated rehearsal for cash. Confirm the exact protected build, test database and mail controls before hosted exercises. |
| Controlled real bookings | **No-go** | Close the P0s for every reachable flow. Prove any excluded flow is unavailable. Iris must successfully operate the exact release on the intended target. |
| Full public launch | **No-go** | Close P0 and P1, verify Production separately, then obtain a public release decision. |

**How to read the evidence.** “Reproduced” means a local action or calculation was executed with synthetic data. “Source” identifies a reachable condition or risk found in code. “Observed” records the specific live read or local browser result. “Open” needs a human decision or further proof. Paths refer to the audited tree. P0 applies before exposure, including to a single customer. A manual control counts only where Iris can demonstrate it prevents the error before harm occurs.

## P0 · Before real customers

### 01 · A guest booking can go to the wrong account

**Reproduced.** With guest rewards active, I completed a booking for a different name using a verified member’s address. The booking acquired that member’s customer ID. Document access then follows that ID. A differing name alone does not prove a mistake, but a mistyped address can expose history, receipts and points. The initial acknowledgement already uses the entered address. **Source risk** — a member form displays the original account while submission uses the current session. Switching accounts in another tab could put the first diver’s emergency details under the second.

**Action and proof.** Confirm the intended recipient before disclosing details or linking records. Bind member submission to the account shown. Provide a traceable correction that preserves financial history and claim deadlines. With two synthetic accounts, check a legitimate nickname, wrong valid address, changed session, correction and access to both members’ documents. Include Tioman individual invoices. A name comparison alone is inadequate.

`src/components/booking-wizard.tsx:235–247` · `src/lib/booking-actions.ts:77–85,111–116,142` · `src/lib/portal-actions.ts:69–80` · `src/lib/overseas-guest-claims.ts:12–35` · `src/lib/payment-documents.ts:11–34,78–84` · `src/lib/tioman-completion.ts:171–204`

### 02 · Saving a profile can overwrite a trip declaration

**Reproduced.** A member with no saved profile had declared PADI Advanced Open Water and 80 dives. A first phone update with the displayed defaults changed the upcoming booking to “Not certified” and zero dives. Updates to custom agency or level text can also be missed. Iris can plan from the wrong experience record.

**Action and proof.** Preserve the submitted record. Apply only deliberate qualification corrections with a visible audit history for Iris. Verify first save, phone-only changes, custom text, multiple departures and past bookings. Keep the agreed self-declaration model and Iris’s responsibility for suitability.

`src/components/diver-profile.tsx:39–41` · `src/lib/diver-actions.ts:26–37` · `src/lib/booking-reservation.ts:85–89`

### 03 · Iris cannot tell who received a briefing

**Reproduced.** One confirmed member and two confirmed guests produced **0 seen out of 2**. Both guests share one empty account identifier in the count. Only the member could read the active-trip message in My Okim. Edits retain prior read marks. The settings editor also implies date changes concern new bookings only, although existing divers can owe a decision before completion. A guest could miss a changed departure or critical instruction.

**Action and proof.** Require a named contact and acknowledgement for every affected diver. Until counts are reliable, Iris should use a reconciled roster, direct follow-up and a fresh notice for material changes. Rehearse the same three people, a revised briefing and a postponement. Account for each response, including a decline, before departure.

`src/lib/message-actions.ts:83,110–145` · `app/(site)/myokim/page.tsx:66–72,122–128` · `src/components/trip-settings-editor.tsx:98–100` · `src/lib/trip-actions.ts:216–225` · `src/lib/portal-actions.ts:48`

### 04 · Re-entering one transfer can settle an unpaid balance

**Reproduced.** On a MYR 1,000 booking, replaying the original MYR 500 request safely returned the same payment. Re-entering the same date and amount from a fresh form created a second payment and reduced outstanding to zero. Equal instalments can be genuine. The application cannot distinguish them from a re-entered transfer on amount and date alone. **Source risk** — mail tracking can fail after cash commits, leaving a “could not be saved” message. I found no routine audited correction for an active booking’s wrong amount, date or diver.

**Action and proof.** Match each entry to distinct bank evidence and reconcile before retrying. Show the committed payment independently of mail status. Define an append-only correction that does not invent a bank refund. Test a lost response, post-commit mail failure, accidental re-entry, two genuine equal transfers and a wrong participant in both payment workflows. Reconcile bank totals, allocations, receipts and ledger.

`src/lib/payment-actions.ts:41–62,80–99` · `src/components/record-payment-dialog.tsx:33–56` · `src/lib/booking-lifecycle.ts:220–227` · `src/lib/tioman-payment-actions.ts:106–132,244–261` · `src/lib/tioman-refunds.ts:101–106`

### 05 · A refund can look like a new debt

**Reproduced.** After completion and a MYR 100 correction on the settled MYR 1,000 booking, the suppressed refund receipt for Iris to forward ended with **Outstanding MYR 100.00**. The printed refund view omits this field. A customer could be asked to repay a legitimate refund. No message was sent.

**Action and proof.** Make the forwarded receipt reflect the closed account. Compare the payment record, printable receipt, invoice and forwarding text in both languages after partial and full corrections, ordinary payments and cancelled-booking refunds.

`src/lib/booking-lifecycle.ts:265–284` · `src/lib/payment-schedule.ts:152–184` · `src/lib/overseas-guest-mail.ts:24–44` · `src/components/receipt-view.tsx:29`

### 06 · Policy promises and cancellation choices need reconciliation

**Observed and source.** The inspected database has three bilingual pilot v1 policies. Local seed drafts do not change them. The pilot promises full repayment for safety declines and an unfulfilled place. The form defaults to diver withdrawal, which retains deposits. The cash preview helps, but the choice becomes fixed and also affects points. Operator cancellation and declined postponement restore spent points under decision 54. A refund entitlement still requires an actual transfer back.

**Action and proof.** Iris must map each case to the intended category and reason before saving. Require deliberate selection and show both cash and points consequences. Rehearse safety refusal, overcapacity, no-show, withdrawal, non-payment, operator cancellation and both postponement choices with deposits, final payment and redeemed points. Verify cash actually returned, retained amounts, receipts, exact restoration and remaining validity. Preserve old accepted versions when publishing approved revisions.

`docs/plans/POLICY-IRIS-REVIEW.md:20–28,169–174` · `src/components/booking-lifecycle-form.tsx:42,101–112` · `src/lib/payment-schedule.ts:190–199` · `src/lib/booking-lifecycle.ts:85–138`

### 07 · The collection and participation rules are unfinished

**Open and source.** Liability wording still awaits review. Age and guardian rules are unresolved. Date of birth and emergency phone only need nonempty text on the server. The privacy consent and version evidence required by the project at booking is missing from the refund, terms and deposit acknowledgements. Enquiry consent is separate. The editor supports English and Chinese. The [Malaysian Commissioner’s privacy notice guide](https://www.pdp.gov.my/ppdpv1/wp-content/uploads/2024/07/Panduan-Penyediaan-Notis-PDP-2022-compressed.pdf#page=16) identifies the national language and English for the statutory notice. Applicability and the appropriate delivery method need qualified Malaysian review.

**Action and proof.** Before collecting real information, Iris and a qualified adviser should approve the controller, recipients, access, retention, correction and deletion practice including WhatsApp and backups, notice at collection, waiver, insurance wording, minors and guardian process. Iris owns medical and participation decisions. Verify future birth dates, non-contactable emergency numbers, a minor, required insurance, consent refusal, changed versions and retrieval of the accepted historical record. Cover enquiry, registration, checkout and organiser-supplied roster data.

`docs/design/MVP-SPEC.md:137,156,248` · `docs/plans/POLICY-IRIS-REVIEW.md:130–134,169–174` · `src/components/booking-policy.tsx:60–70` · `src/lib/booking-actions.ts:94–105` · `src/lib/booking-reservation.ts:63–65,93–94` · `src/lib/trip-requirements.ts:44` · `src/db/schema.ts:315`

### 08 · Refunds can consume unrelated points

**Reproduced in the accounting function.** Start with 100 expired, unused overseas points and a current 100-point award with 20 spent. Reverse 10 on the expired award. Posting expiry first left **70 available**. Reversing first and expiring the remaining 90 left **80**. The overlap adjustment currently applies to issued Tioman entitlements. A customer can lose 10 valid points solely because of posting order.

**Action and proof.** Ensure a reversal of unused expired credit cannot debit another award. Verify both orders through the ledger, partial spending, actual over-redemption, retries, restored awards and Malaysia month-end boundaries. Require agreement between portal, My Okim and actual redemption. Hold affected rewards until this passes.

`src/lib/points-accounting.ts:86–101` · `src/lib/portal-actions.ts:147–149` · `src/lib/booking-lifecycle.ts:175–197`

### 09 · Tioman group quotes can diverge from saved amounts

**Calculated and traced.** In a two-student example, the first diver paid MYR 850 against a MYR 1,700 fee. The second withdrew before paying a deposit. Selecting the smaller group rate previewed MYR 1,800 and MYR 950 due for the remaining diver. The save branch skips repricing in this case, leaving MYR 850 due. The preview calculation was executed and the save condition inspected. Separately, the attendance guard for organiser additions does not cover all direct additions. A later deposit could lower a completed diver’s fee after invoice issuance. That second outcome needs reproduction.

**Action and proof.** Apply one eligibility rule to preview and save. Protect issued invoices and completed fees from ordinary roster edits. Check paid and unpaid withdrawals, both rate choices and a third deposit after two completions. Confirm the bank date when entering payments late. Start-day settlement uses that date and can block completion even at zero current balance.

`src/components/tioman-adjustments.tsx:73–76,279–286,332–342` · `src/lib/tioman-pricing.ts:25–35` · `src/lib/tioman-cancellation-action.ts:131–134` · `src/lib/tioman-roster-management.ts:29–40` · `src/lib/tioman-roster-price.ts:22–51` · `src/lib/tioman-completion.ts:152–181` · `src/lib/tioman-visits.ts:85–99`

### 10 · There is no verified release and database pair for customers

**Observed.** The protected Iris alias resolves to the December 8 build. Its current source SHA and database identity were not attested. Production still points to the recorded placeholder deployment. No project-scoped Production variables were listed. The current build guard requires six. The hosted database inspected separately contains just one published on-request trip. No scheduled launch inventory was present. Mixing rehearsal and live data or taking reservations on stale terms would be difficult to unwind.

**Action and proof.** Jeff should identify the release SHA, runtime, deployment, protected access policy and database branch for each environment. Compare a non-secret database identity from the running release to the intended target. Separate synthetic work from customer records. Verify anonymous, authorised Iris and invited-customer access, callback destination, exact inventory, dates, capacity, prices and policy versions. A protected alias may block invited customers before application sign-in. Do not open access globally to solve that problem.

`docs/STATUS.md:31–35` · `docs/plans/MULTI-DEPOSIT-SESSION-HANDOFF.md:43` · `next.config.js:24–34` · deployment observations below

### 11 · Sign-in, payment directions and document forwarding are unproven

**Observed and open.** Earlier instructor sign-in evidence predates this release. Local tests used suppressed or simulated mail. The inspected database lacks confirmed transfer instructions and public WhatsApp configuration. Checkout directs the diver to Contact for WhatsApp, while the fallback asks them to contact Okim for account details. A guest may reserve a place without a usable payment route. A missing forwarding recipient leaves failed documents for Iris to retry.

**Action and proof.** Verify the intended inbox, sender, domain, callback, owner binding and actual contact route privately. After separate approval, run the minimum controlled inbox checks covering Iris, invitation and verification, member sign-in, guest acknowledgement, claim link, overseas forwarding and Tioman receipts and invoices. Record provider outcome, inbox arrival, correct recipient, working link and reference. Simulate failure, inspect the queue, retry safely and reconcile once. Verify Iris can act on an unconfirmed acknowledgement after five minutes. No real mail was sent during this audit.

`docs/STATUS.md:52,83,103` · `src/lib/emails.ts:21–28` · `src/lib/booking-notifications.ts:12–35` · `src/lib/overseas-guest-mail.ts:12,62–99` · `src/lib/tioman-document-mail.ts:14,53–62` · `src/lib/payment-instructions.ts:12–20` · `src/components/booking-wizard.tsx:332`

### 12 · Recovery has not been demonstrated

**Observed and open.** The inspected Neon project reported a 21,600-second history window, **six hours**. The older backup evidence predates subsequent migrations. No restore of the current data and schema was demonstrated. An application rollback cannot reverse a bank transfer, retract mail or reconstruct lost decisions.

**Action and proof.** Jeff and Iris should agree how much work may be lost and how long bookings can stop. Before real records, approve a recovery point and restore into a separate restricted target. Time the recovery, compare all tables and triggers, reconcile a booking through payments, receipts, rewards and pending mail, and verify sign-in with sends disabled. Rehearse stopping intake and reverting to a compatible build, including manual reconciliation of subsequent bank activity. Keep an independently recoverable copy appropriate to the agreed retention period. No restore, migration or rollback was run here.

[Neon restore guidance](https://neon.com/docs/postgres/backup-restore/branch-restore) · [Vercel application rollback](https://vercel.com/docs/instant-rollback)

## P1 · Before public launch

A controlled pilot must explicitly cover these risks by hand or exclude the relevant workflow. Any unresolved issue affecting money, identity or safety in that pilot blocks it.

| Finding and evidence | Business impact | Action and verification |
|---|---|---|
| **13 · Departure identity.** Dates are part of offer validation but absent from the checkout review, success summary and acknowledgement. `src/components/booking-wizard.tsx:199,298–320`, `src/lib/emails.ts:22–28`. | Two departures with the same title are easy to confuse. | Carry the agreed travel dates through all three surfaces. Test both languages, direct links, renamed departures and a date change while reviewing. |
| **14 · Registration and guest recovery.** Regular sign-in gives a neutral answer even when no email will be sent. A new invitee may need the invitation link. A member taking the last seat as a guest cannot simply sign in later to redeem before payment. `src/auth.ts:93–105`, `src/components/account-sign-in.tsx:22–31`, `src/lib/booking-reservation.ts:58–61,85–88`, `src/lib/portal-actions.ts:112–128`. | Repeated sign-in attempts, stranded places and lost discounts. | Explain the correct route without revealing account existence. Warn before guest submission and verify a recipient-confirmed recovery without cancelling the last seat. Check expired, full and already-used invitations. |
| **15 · Rewards activation.** The inspected database lacks `points_rules`, `overseas_guest_rewards` and `tioman_rewards`. Members can earn at defaults. Overseas guests need activation and a positive award. Tioman needs versioned course amounts or the spending switch. The portal can promise an invitation regardless. `src/lib/portal-actions.ts:66–86`, `src/lib/tioman-reward-rule.ts:28–51`, `src/components/portal-view.tsx:465`. | Unequal treatment and promises the system will never fulfil. | Iris must confirm terms before any offer. Verify before/after activation, zero points, first verification, one-calendar-month inclusive deadline, unchanged resend deadline, original expiry and no unintended retrospective credit. |
| **16 · Publication lifecycle.** Saving live content can remove required bilingual details. Published cancelled or completed trips lack a normal unpublish path and can remain shareable. Booking itself is guarded. `src/lib/trip-actions.ts:289–324,345–364,396`, `src/lib/seamless-actions.ts:35`, `src/lib/public-trip-filter.ts:4–5`. | Stale offers, incomplete terms and conflicting edits. | Recheck publication requirements and concurrent changes on save. Verify withdrawal from lists, Contact and link previews while keeping existing history and documents accessible. |
| **17 · Enquiries and waitlists.** Handling a waitlist item removes it from the visible pending queue. The public form implies follow-up. `src/components/portal-view.tsx:330–349`, `app/(site)/portal/page.tsx:99`, `src/lib/seamless-actions.ts:61–66`. | Iris may lose the next interested diver when a place opens. | Assign a daily queue owner. Keep open interest retrievable per trip until resolved. Rehearse acknowledgement, later cancellation, outreach and final disposition. |
| **18 · Instructor powers.** Instructor settings include receiving instructions and instructor access. Environment and stored lists combine. Owner-only member actions separately require a verified configured ID. `src/auth.ts:22–37`, `src/lib/trip-actions.ts:417–419,483–503`, `src/lib/registration-owner.ts:6–16`. | A delegate may have broader access than intended. Removing a stored entry may leave access intact. | Restrict the pilot to approved operators. Before adding a delegate, agree who can change financial and access settings. Demonstrate least privilege, removal, session expiry, owner-only directory and manual awards. |
| **19 · Mail capacity and uncertain retries.** Fifteen invitations plus fifteen verifications can consume the shared 30/hour allowance including instructor sign-in. Other sends fall outside it. Overseas retries can outlive the provider’s [24-hour key window](https://resend.com/docs/dashboard/emails/idempotency-keys). `src/lib/invitation-send-budget.ts:6–21`, `src/auth.ts:108–114`, `src/lib/overseas-guest-mail.ts:63–99`. | Iris may be locked out or forward duplicate documents. | Check actual [provider limits](https://resend.com/pricing) and remaining quota. Protect operator access. Simulate a peak hour, timeout and uncertain send beyond the window. Require delivery review as in the Tioman flow. |
| **20 · Public acceptance.** Phase 2 phone acceptance predates Phase 3. Official origin and artwork approval, actual sharing, device accessibility and Iris’s About review remain open. `src/lib/public-metadata.ts:13–35`, `app/share/[image]/route.ts:7–20`, `app/(site)/about/page.tsx:38–41,112`. | Missing canonical URLs, unverified public claims or an inaccessible booking path. | Confirm instructor credentials, pricing, inclusions and contacts with Iris. Run both languages on real phones and with a screen reader through checkout, dialog reopen, errors and confirmation. Verify approved HTTPS origin, canonicals and fresh/cached shared links for a page and a published trip. |

## P2 · Recommended improvements

| Finding and evidence | Business impact | Action and verification |
|---|---|---|
| **21 · Bilingual titles.** At both tested widths, Chinese checkout kept “Book a trip - Okim Dive”. Portal sign-in inherited the home title. `app/(site)/book/[tripSlug]/page.tsx:19`, `src/components/site-i18n.tsx:78–94`. | Misleading tabs and screen-reader announcements. | Localise route titles and check initial load, language switches, Back and Forward after hydration. |
| **22 · Hold count.** Withdrawn divers can count as overdue even where all remaining places are paid. `src/lib/tioman-portal-data.ts:181–187`, `src/lib/tioman-bookings.ts:91–95`. | Iris may chase a settled party. | Use the same active roster for the count and extension decision. Check one withdrawal, one paid place and an elapsed hold. |
| **23 · Departure facts.** Copying can retain an old exchange rate. A newly entered end date maps to midnight UTC, allowing completion from 08:00 Malaysia time on that day if participation is confirmed. `src/lib/trip-actions.ts:40–50,94–107,188,198–205`, `src/lib/portal-actions.ts:43–48`. | Incorrect points conversion or early completion. | Reconfirm rates before publishing. Iris should confirm actual final participation before completing. Test a copied foreign trip, final-day boundary and older local dates. |
| **24 · Document names.** Member documents can use the profile name while the booking holds a different full name. `src/lib/payment-documents.ts:24`, `app/(site)/portal/page.tsx:96`. | A preferred name can confuse a shop manifest or reimbursement claim. | Agree which name belongs on each document. Compare booking, roster, invoice, receipt and reprint after a profile change. |
| **25 · Schema differences.** Hosted PostgreSQL 18 uses time-zone-aware columns for `bookings.hold_expires_at` and `reminder_sent_at`. Rehearsal PostgreSQL 17 and `src/db/schema.ts:192–193` use plain timestamps. Four unique indexes also differ in how constraints are represented. | A later schema change or revived timer could misinterpret dates or duplicate an existing safeguard. | Record intentional differences and test time-zone round trips and duplicate rejection on a disposable equivalent. Review any targeted SQL separately. Never replay a migration on an existing database. |

## P3 · After launch

**26 · Portal history growth.** Several queries in `app/(site)/portal/page.tsx:25–37,96–133,150–172` read full collections. The nearly empty hosted dataset cannot establish how a busy season will perform. Measure local response sizes and times using realistic synthetic history. Introduce paging only where measured load warrants it and verify totals and older records remain accessible.

## Evidence and scope

### Source and release

- Reviewed changes from local `main` at `f5a5e36` through GitHub branch tip `62cc645`, local `16bf32d` and pending work. The tracked comparison spans 87 files. At entry, 27 tracked files were modified and nine were untracked. Some “local only” labels in `docs/STATUS.md` predate the push. Neither the GitHub tip nor local HEAD contains this full tested tree.
- Release risk under finding 10 includes untracked dependencies such as `src/lib/public-metadata.ts` and `app/share/[image]/route.ts`, the local database scripts, regression tests and pending Contact draft changes. When separately authorised, review the explicit file list, build a clean checkout of the intended SHA and repeat the checks. A tracked-only copy of pending edits would omit imports. No redesign is indicated.
- Vercel project `jefflyts-projects/okim-dive` has no connected Git repository. Its project default showed Node 26.x, while `package.json` targets 24.x. The domain list showed no custom domain. Protection showed `all_except_custom_domains`. Confirm effective access for each hostname.
- Iris Preview resolved to `dpl_CcoEQhxrvRw8f7AhH9MpdGXjdocH`, December 8, Singapore, Node 24.x. Project key listings showed database, authentication secret, sender, provider and instructor keys. I could not confirm `AUTH_URL`, `IRIS_DOCUMENT_EMAIL` or `OKIM_REGISTRATION_OWNER_USER_ID` from those listings. Key presence cannot establish runtime values or deployment overrides.
- Production resolved to `dpl_2HnwqTCcYYNDNcLx7rCoFPixG8qt`, November 24, US East, Node 26.x, the previously documented placeholder. With only the visible project configuration, the current Vercel Production build would fail its required-key check. Also verify instructor access, registration owner and `OKIM_PUBLIC_ORIGIN`, which the guard does not enforce. Deployment metadata was checked without exercising live customer routes.

### Database and controls

- Read-only inspection of the documented OkimDive Neon branch named `production`, database `neondb`, found 45 tables. The branch name does not establish a Vercel connection. All 11 expected non-internal triggers were enabled. Trigger definitions, function bodies and index-definition fingerprints matched rehearsal. No invalid index or unvalidated constraint was found. Migration history remains unverified.
- Seven tables had rows — 16 audit events, one user, one customer, one Tioman instructor, one published on-request trip, three policies and one instructor-list setting. The other 38 were empty, including bookings, payments, transfers, points, enquiries, sessions and mail. No obvious synthetic user or demo trip surfaced. Preserve the existing records until their owner confirms provenance. Other targets and external inboxes were not cleared or certified.
- Useful controls include capacity locks, stale-offer and policy checks, conflict checks on instructor calendars, scoped roster links, verification-time invitation capacity, owner checks on manual grants, document ownership checks, earliest-stage payment allocation, source-linked refunds and settlement before completion. See `src/lib/booking-reservation.ts:31–75`, `src/lib/instructor-availability.ts:29–73`, `src/lib/tioman-public-roster.ts:42–60,128–164`, `src/lib/registration-verification.ts:95–156` and findings 01, 04 and 06. Access review covered application logic and existing functional tests. It does not establish independent security assurance.

### Fresh verification

| Check | Result and limit |
|---|---|
| Local code | Lint, TypeScript without emit, whitespace and isolated Next production build passed under Node 24.18.0. The build used local dependencies without hosted credentials or a database. The separate browser rehearsal substituted the local database adapter and exercised test identities with delivery disabled. |
| Finance and operations | 51 payment unit tests, 78 database tests and 64 isolated production-build browser journeys passed. Included guest/member checkout, registration, calendar, roster, held capacity, mixed payments, invoices, claims, redemption and manual awards. One separate simulated sign-in rejection/recovery test passed. |
| Public pages | 74 Chromium checks passed. Two mobile-only cases skipped on desktop. External-font-dependent console cases excluded. Separately, 12 routes × two widths (390 and 1280 px) × two languages produced 48 states with no horizontal overflow or page exceptions. Checkout transferred about 0.66 MiB at both widths and mobile Courses 0.80 MiB for local response bodies excluding background route requests. Five 1200 × 630 JPEGs built. These are local measurements. |
| Fixture control | Financial runs used `TIOMAN_REHEARSAL=migrated`, loopback port 55433, `okim_tioman_migrated`. The harness generated per-test identifiers and cleaned its rows. The extra transaction used root `okim-audit-f1fb1646-53d1-4615-87e8-1104cb763c32` with member, staff, guest and two roster suffixes. Four suppressed messages and all linked records rolled back. Counts and ordered row fingerprints across all 45 tables matched the baseline after the database run, browser run, probes and final recheck. Only the original instructor row and setting remained. |
| Boundaries | The existing port 3100 listener stopped during review. I restarted the same local preview build with mail disabled, using its separate loopback demo database on 55437. Financial verification stayed on 55433. No hosted writes, migration replay, real emails, shared-service suite, commits, pushes or deployments. No audit screenshots retained. |

## Recommended sequence

1. **Engineering** — preserve failing examples for findings 01–05, 08 and 09 as local regressions before fixing them. Start with identity and the diver declaration. Keep the approved checkout layout.
2. **Iris and Jeff** — settle findings 06–07 and the actual reward offer. Verify customer contact, access roles and which trips will be offered. Obtain qualified policy review.
3. **Release owner** — establish the exact protected build and isolated target, recovery proof and approved inbox checks. Have Iris run a guest and a member through enquiry, booking, full payment, a changed date, refund, completion and document reconciliation using separate cases. Include a mixed Tioman party if offered.
4. **Go or hold** — allow private synthetic rehearsal now. Keep controlled real customers on hold until the applicable P0 evidence exists. Keep public launch on hold until P1 and a separate Production review also pass. Stop intake on any unexplained recipient, booking, cash or recovery discrepancy.

## Local repair record

**30 December 2026 · First engineering pass · working tree only.** This record supplements the audit. Iris can rehearse privately using synthetic data. Controlled bookings and public launch remain on hold. No production data was repaired. Local work includes untracked dependencies and tests. Promoting the current Git commit would omit these changes.

### Guest address decision

Jeff chose to keep guest checkout. The following rules apply while the booking remains a guest booking. Iris must check the address directly with the individual diver before completion. The instructor records participation separately. Changing the address clears the confirmation. A verified mailbox alone cannot establish which diver attended. [Linking before the first payment](#1-january--finding-14-follow-up) is a separate action.

- **Before completion** — the first guest email retains the booking reference and general instructions. It omits the name, trip, dates and amounts. The confirmation page still shows the payment schedule. The reference alone must never be accepted as proof of identity. Iris should confirm the contact before forwarding any receipt.
- **At completion** — correct the address in the dialog if necessary. A matching verified member can immediately receive the eligible booking, access to its documents and credit. An unverified recipient can claim within the original window. Legacy overseas claims without an instructor confirmation wait for an explicit check. Preserve the associated audit events when retaining or restoring pending claims.
- **Before linking** — use **Check guest email** on the booking. Only unlinked records can change. A correction records the actor, time, old and new addresses and prior mail states. Reusable forwarding text uses the new contact. Documents still go to Iris. Corrections cannot retract past deliveries. The claim deadline, award expiry and cash history stay fixed. After the deadline the original address can still be checked to reconcile an on-time verification. A changed destination is blocked.
- **Tioman** — the same direct check applies to an individual address used at completion and to a pending reward correction. A diver who has no address can still complete. This does not establish the identity of a sponsor or shared payer. Preserve separate receipt and individual invoice checks.
- **Limits** — confirmation is an instructor attestation using the existing instructor role. Iris must actually make the check. Review both [sources of instructor access](#1-january--finding-18-follow-up) with Iris. If a linked account is disputed, stop forwarding and reconcile access, cash and rewards with Jeff. Never move the ledger by editing an address.

### What changed and what remains

| Finding | Local change and evidence | Still needed |
|---|---|---|
| 01 · Identity | Member forms check the displayed account against the submitting session. A two-account database check denied the original member both documents, gave the corrected member the invoice and receipt, and issued one award on replay. Changed pending invitations keep their deadline. | Iris should demonstrate correcting a typo, verifying a nickname and handling an already-linked dispute. Check actual inboxes only with approval. For finding 13 keep departure details on the guest checkout and confirmation page, outside unconfirmed guest mail. |
| 02 · Declarations | A phone-only update preserved the submitted qualifications. Intentional changes, including custom text, update only affected fields on active upcoming bookings and notify Iris with an audit record. Stale qualification forms are rejected. | Check several future departures and a past trip together. Iris must still review dive suitability. |
| 03 · Briefings | Member counts follow the actual audience and current message version. Two guests now have separate booking references for follow-up. An edit requires a fresh member read. | Iris must contact guests directly and reconcile each response. A read mark cannot prove understanding or acceptance of changed dates. |
| 04 · Payments | The initial same-booking warning missed repeat entries on other bookings. See the [31 December follow-up](#31-december--finding-04-follow-up) for the cross-workflow checks and correction rules. | Rehearse with Iris, reconcile older credits and verify delivery and recovery before release. |
| 05 · Refunds | Newly queued guest refund receipts omit the misleading outstanding balance. Checked partial, full and cancellation refunds in both languages. | Inspect any previously queued messages before resend and compare the actual forwarded documents with bank evidence. |
| 06 · Cancellation | No category is preselected. The instructor sees the deposit and refund consequences and a points warning when applicable. | Iris must approve the policy mapping and test each refusal, withdrawal, cancellation and postponement outcome. |
| 07 · Privacy and declarations | [Scheduled checkout](#1-january--finding-07-follow-up) asks separately for privacy consent and keeps the version, language and time. Both booking paths check the date of birth and emergency number. | Iris and a qualified adviser still need to approve the notices, handling of personal details, liability terms, insurance, age and guardian rules. Check that emergency contacts are reachable. |
| 08 · Rewards | An overseas reversal now accounts for unused points already expired. Both posting orders and a retried refund allowed the same remaining 80 points to be redeemed in PostgreSQL. | Compare My Okim and portal against the ledger during the operator rehearsal. Confirm the launch offer before activation. |
| 09 · Tioman | An unpaid departure from a group no longer previews a tier change. Two completed fees and invoices stay fixed when a third deposit arrives. Completed divers still count toward the group tier. | This assumes a completed invoice is final. Confirm with Iris how to handle exceptional late adjustments and additions. Earlier uncompleted fees can still qualify for reductions. |
| 13 · Departure identity | [Scheduled checkout](#1-january--finding-13-follow-up) uses the departure’s local dates. The accepted title and dates accompany the booking reference and verified member acknowledgement. | Confirm the wording on a phone. Check actual inbox delivery and historical records separately. |
| 14 · Guest recovery | [Link member](#1-january--finding-14-follow-up) lets a listed instructor link the verified account before the first payment while preserving the seat and reference. Sign-in explains how new divers can join. | Rehearse direct identity confirmation, a mismatched email and access to documents with Iris. Verify actual delivery separately. |
| 15 · Overseas points | [One earning rule](#1-january--finding-15-follow-up) covers new guest and member completions. Eligible guests have one calendar month to verify. | Iris must confirm terms, actual rates and the effect of removing the guest activation date. Check Tioman settings separately. |
| 16 · Trip publication | [Whole-trip withdrawal](#1-january--finding-16-follow-up) hides cancelled and completed trips from public view. Instructors and members keep their history and eligible documents. | Confirm temporary withdrawal and completion with Iris. Check shared links on the intended release. |
| 17 · Waitlist | [The next waiting diver](#1-january--finding-17-follow-up) gets exclusive access for up to 72 hours from opening. A decline or expiry passes the seat along. | Rehearse manual sharing and handoff with Iris. Check earlier requests against current vacancies before rollout. |
| 18 · Instructor access | [Shared portal](#1-january--finding-18-follow-up) keeps global settings and policy publication with verified Iris. Other listed instructors retain booking details and financial operations. | Confirm the actual owner account and both lists, including overlaps. Verify removal and expiry on the intended release. |
| 19 · Email capacity and retries | [Dedicated Brevo delivery](#1-january--finding-19-follow-up) reserves instructor sign-in capacity and stops automatic retries when delivery is uncertain. | Confirm actual quota, sender authentication, policy wording and controlled inbox delivery. Check unresolved prior mail with its original provider. |

### Verification after the repairs

| Evidence | Result |
|---|---|
| Working tree | Lint, TypeScript without emit, whitespace checks and an isolated production build passed. The server on port 3100 still returned HTTP 200 on the earlier build. |
| Local calculations and mail content | 56 payment unit tests passed, including both languages for the reduced guest acknowledgement. |
| Migrated rehearsal | 93 database checks passed across 20 selected files. Includes a conflicting guest address on the same departure, a receipt in flight, stale confirmation, an expired claim, both verified recipients, and the refund and expiry order tests. |
| Browser | 73 isolated Chromium journeys passed using the built test application, one worker and local mail suppression. English and Simplified Chinese completion and guest claim flows passed at 390 and 1280 px. |
| Cleanup | All 11 financial triggers were enabled. Row counts and ordered row fingerprints across 45 tables matched the baseline after the browser and final database runs. Only the pre-existing setting and instructor remained. Temporary builds and screenshots were removed. |

No real messages, hosted writes, migration replay, shared-service suite, commits, pushes or deployments. Browser checks cannot establish actual delivery, physical-phone accessibility, Iris’s acceptance or recoverability of the hosted release.

### Handover

Use `/Users/jefflee/Documents/AIProjects/okim-dive` on `feature/mobile-first`. Local HEAD is `16bf32d`. The last verified pushed branch tip is `62cc645`. Preserve the entire working tree. The existing port 3100 preview uses the earlier build and demo database. Financial checks use only `TIOMAN_REHEARSAL=migrated` on loopback port 55433. Use the [rehearsal instructions](../../README.md#overseas-guest-rehearsal). Record and remove disposable fixtures.

**Order of work** — local engineering through the mail changes in finding 19 is ready for private rehearsal. Physical checks with Iris and the release gates remain open. Keep departure details out of unconfirmed guest mail under finding 01. Save the synthetic payment correction rehearsal for Iris's walkthrough. The policy decisions in 06–07, the release, forwarding and recovery checks in 10–12, Tioman reward verification in 15 and physical acceptance in 20 remain open. Keep hosted checks read-only. No migration replay, shared-service suite, real sends, commits, pushes or deployments without separate approval.

### 31 December · Finding 04 follow-up

**Operational ownership settled.** Iris handles payment corrections and exceptions herself. Jeff is the CTO and has no operational approval step. Jeff approved the [correction workflow](../superpowers/specs/2026-12-31-payment-corrections-design.md) for [local implementation and testing](../superpowers/plans/2026-12-31-payment-corrections.md). Finding 04 remains open.

**Before the change.** Retrying the original request reused its receipt in both workflows. An equal RM500 payment on the same overseas booking triggered a warning. Entering those details against a second booking confirmed both. Tioman accepted a fresh entry with the same RM850 transfer reference, payer, date and allocation, issued a second receipt and reduced the balance to zero. The migrated rehearsal on port 55433 suppressed four messages. Fixture root `p04-ab3ce14d-3f69-4ab4-aee1-531db3f74a34` rolled back. All 45 table counts and fingerprints matched the baseline.

**Bank checks.** Use the same receiving account label and bank transaction ID every time. Where no ID exists, use the statement month and line. A different label, typo or switching evidence methods can disguise a duplicate. Every affected replacement needs linked evidence, including later instalments. Only verified Iris can link an older receipt or confirm distinct equal credits. An unlinked duplicate can be retired against a linked receipt for the same amount and bank date. Tioman also requires the same payer. Conflicting evidence stays unresolved.

**Scope.** Correct active bookings before departure within one trip and currency, or change a split within one Tioman activity with the payer fixed. A move of RM500 from Amy to Ben leaves RM0 on Amy, RM500 on Ben and RM0 refunded. Changing the amount or date can change later allocations, receipt totals and future refunds. Keep the old documents. Withdraw their links and issue replacements where the facts changed. Iris follows up privately on copies already shared. A receipt still marked as sending blocks correction and retry even after a timeout. A stalled worker needs delivery reconciliation.

**Exceptions.** Stop if a correction would undo protected settlement, change agreed group fees, conflict with a redemption or touch actual refunds, attendance or issued rewards. Iris decides how to reconcile the case. There is no automatic override. She still needs to test expired holds, shop reconfirmation, genuine equal payments and guest forwarding. Only record a refund when money was returned.

**Recovery dependency.** Keep `audit_log` with the financial tables in backups and restores. It identifies superseded cash, evidence and saved operations. Restoring the money without those events, or rolling back to readers that count all original rows, can double count a credit. Verify the release and restore together before accepting real payments.

**Local verification.** The [plan and reproducible checks](../superpowers/plans/2026-12-31-payment-corrections.md#local-commands) cover 56 unit tests, 130 database checks and 16 browser journeys. All passed on the local build. Four concurrent attempts against one overseas receipt produced one correction and one current receipt. A delayed sender blocked correction after 25 simulated hours. Tioman preserved a place secured at RM850 through a fee increase. After that place was lost and earned again at RM900, a correction to RM870 removed the new qualification. Ambiguous price histories stop for Iris to review. The browser checks covered both languages at 390 and 1280 px, private data, stale and lost responses, same-name participants, replacement links and one consolidated guest payment after duplicate removal. Lint, typecheck, whitespace and the isolated production build passed. All 45 table counts and fingerprints matched after cleanup. Hosted checks, real delivery, physical-device and human acceptance remain separate.

### 1 January · Finding 07 follow-up

**Scope.** Local work only. Finding 07 remains open for policy and operational decisions. The [collection review](../superpowers/specs/2026-12-31-booking-privacy-design.md#what-each-action-establishes) distinguishes each handoff. No policy text was published and no previous acceptance was inferred.

**Booking.** Guests and members can read the versioned privacy notice beside their details. They must make a separate choice. The refund and terms review and deposit acknowledgement remain in place. A missing or incomplete document blocks new checkout. A changed version requires a fresh review. The optional sign-in address cannot change the guest booking email. Changing the diver’s name or booking email clears the acknowledgements, insurance and medical declarations. A retry of the same saved operation keeps the original booking, invoice and acceptance.

**Iris's check.** Open **Portal → Trips → All bookings → Info**. Match the privacy version and language to **Settings → Policies → Privacy → Version history**. The booking shows the acceptance time in Malaysia. If the choice, version, language or time is missing, the record shows as incomplete. Preserve the versioned text, booking and acceptance event together when restoring data. Check that the release database role can take the short policy table lock used during checkout.

**Input limits.** Date of birth must be a real calendar date through today in Malaysia. Emergency numbers allow 7–15 digits and common local and international formatting. This screens typing errors only. Iris needs to confirm reachability and decide eligibility. No minimum age or guardian rule has been set. Review notice wording, language, delivery at collection, access, retention, correction and deletion, including WhatsApp, backups and organiser-supplied details, before taking real bookings.

**Other forms.** Enquiries and waitlists require one affirmative follow-up choice. Contradictory submissions used to pass if the first value was affirmative. New waitlist events reference the enquiry ID. Iris can still read the address in the enquiry. Existing events were left intact. Registration verifies a mailbox and the Tioman organiser supplies roster details. Neither creates a diver's booking acceptance.

**Browser privacy.** Checkout, enquiry and first-time member name forms now use POST to keep personal details out of URLs if submitted before JavaScript loads. Completing these forms still requires JavaScript.

**Local verification.** The [commands and results](../superpowers/plans/2026-12-31-booking-privacy.md#1-january-2027-evidence) cover 181 database checks, 56 payment unit tests, 55 browser journeys and two English interface scans. All passed. Earlier failures reproduced invalid consent, draft loss after missing wording and insurance or medical declarations carrying over to a different diver. Both guest and member tests now retain the latest contact and equipment edits while clearing the choices. All 45 local tables matched their starting state. Physical checks with Iris come after engineering. No hosted test, real email, migration or release.

### 1 January · Finding 18 follow-up

**Decision.** Jeff chose the [shared portal](../superpowers/specs/2027-01-01-portal-permissions-design.md). Iris controls global settings and policy publication. A verified listed instructor can still see booking and emergency details and work in Actions, Trips and Money, including trip edits, payments and refunds. Giving someone access is a decision to trust them with those operations. Teaching assignments alone confer no portal privileges.

**What the local checks found.** A second instructor could change the receiving instructions, grant access and publish policies. Saving the combined list also copied deployment addresses into the database. A failed audit insert could leave a payment change in place. The permission checks now use Iris’s verified, configured account for administration. Settings and policies commit with their audit records. The member directory, invitations, manual awards and payment corrections retain their existing owner restrictions.

**Removal.** The deployment list and stored addresses each grant access independently. Removing a stored entry takes effect on the next protected server request if there is no other source. Already displayed information may remain on a device. A former instructor may still access their own My Okim records. No live address or session was changed.

**Before the pilot.** Confirm the verified owner ID against the correct release database and review both access sources privately with Iris. Check that each listed person is approved for diver data and real money. Remove obsolete deployment entries only with separate release approval. Rehearse removal and expiry against the intended build. Keep controlled bookings on hold pending the remaining P0 checks.

**Local evidence.** [Commands, cases and cleanup](../superpowers/plans/2027-01-01-portal-permissions.md#local-commands) cover protected writes, policy links, stale forms and removal during a signed-in session. Chromium checks used English and Simplified Chinese at 390 and 1280 px. The migrated rehearsal returned to its original state. The shared preview on port 3100 still serves the earlier build.

### 1 January · Finding 13 follow-up

**What changed.** The checkout review and confirmation distinguish travel dates from payment deadlines. The reservation uses the trip's own calendar. [The accepted departure](../superpowers/specs/2027-01-01-booking-departure-design.md) is stored with the existing acceptance event. If a submission succeeded but its response was lost, an exact retry can recover the original title and dates after a later edit. Older events without this information cannot establish the original dates. No historical record was rewritten.

**Recipient check.** Only a verified member's acknowledgement includes the booked dates. The app rechecks the booking, acceptance actor, account and address before sending. If they disagree, the booking remains saved and the failed acknowledgement needs follow-up. An unconfirmed guest receives only a reference and general guidance under finding 01. No provider or live mailbox was used.

**Local evidence.** [Checks and cleanup](../superpowers/plans/2027-01-01-booking-departure.md#local-commands) cover the last place, direct links, a lost response, changed names and dates, phone and desktop layouts and blocked recipient mismatches. The shared preview predates this repair.

### 1 January · Finding 14 follow-up

**Decision.** Jeff approved [recovery by any currently listed instructor](../superpowers/specs/2027-01-01-guest-member-recovery-design.md). A member who reserved the last place as a guest keeps the same seat and booking reference. For an eligible upcoming scheduled booking, choose **Link member** before recording the first payment. Compare the booked diver with the verified account, check the request directly with that person and confirm. Correcting a typo alone gives no access. Only Iris can invite new members through the directory.

**Access and money.** The member can see the booking and eligible documents. The instructor can then apply eligible points separately before payment. Linking records the original guest details and the instructor in the audit history. It preserves the hold, invoice, stages, declarations and cash history. Stale payment forms stop working. A prior payment, even a withdrawn receipt, a pending date decision, a conflicting place or an ambiguous match prevents linking. Leave those bookings in place and refer them to Iris. No points, email or account creation follow from the link itself.

**Sign-in.** If the member name is missing, ask the diver to save it under **My Okim → Profile** before reopening **Link member**. A member following an invitation to a full or withdrawn trip can still sign in at My Okim. For an open trip the sign-in link takes one extra redirect so a guest who books the last seat keeps the confirmation on screen. Valid sign-in requests receive the same public guidance even during a cooldown. Review the old shared-service test `tests/rate-limit.spec.mjs` under finding 19. It expects a separate name step and throttle messages. Keep that suite off hosted services until it has been reconciled and explicitly authorised.

**Limits.** [Local commands and evidence](../superpowers/plans/2027-01-01-guest-member-recovery.md#local-commands) cover synthetic accounts and suppressed mail. The portal records the instructor's confirmation. Only the instructor can check who actually requested access. Rehearse this with Iris before the pilot. Verify sign-in delivery and access on the intended release separately.

### 1 January · Finding 15 follow-up

**Decision.** Jeff chose [the same overseas earning rule](../superpowers/specs/2027-01-01-overseas-points-design.md) for guest and member bookings. The trip’s exchange rate converts payment currency to ringgit. The shared earning rate converts eligible ringgit into points. Each verified payment is calculated separately after refunds. Guest checkout does not change that rate.

**What changes on release.** New individual completions no longer depend on a separate guest activation date. A matching verified account can receive a positive award immediately after the instructor confirms the guest’s address directly. Other eligible guests have one calendar month from completion to verify, inclusive in Malaysia time. Resending an invitation preserves that deadline. Later verification does not move award expiry. A zero award still allows the invoice to go to Iris and creates no invitation. Previously completed bookings receive no backfill. The old settings row, if present, stays in place.

**Limits.** [Local checks](../superpowers/plans/2027-01-01-overseas-points.md#local-commands) use suppressed mail. Before release, review the [existing policy wording](../plans/POLICY-IRIS-REVIEW.md), actual rates, any scheduled guest activation and resulting mail volume with Iris. Tioman's versioned course amounts and spending rule remain separate. No hosted setting, policy, award or mail delivery was changed.

### 1 January · Finding 16 follow-up

**Decision.** Jeff approved [automatic withdrawal](../superpowers/specs/2027-01-01-trip-publication-design.md) when the instructor cancels or completes a whole trip. Changing one diver’s booking leaves the listing in place. A failed closure keeps the previous publication state. Full trips still take waitlist requests, departed trips remain visible with bookings closed and Tioman stays on request.

**Old links.** Previously published cancelled and completed records disappear without rewriting them. Trips, Contact and new link previews use the same rule. Old detail and booking links show a localized unavailable page with a link to current trips. It gives the same response as an unknown address. If the trip closes during registration, the member can continue to My Okim. Private booking records, points and eligible documents remain accessible.

**Editing.** Use **Unpublish** in trip settings to hide a departure temporarily. Use **Close trip** to complete it. Save settings before publishing. The portal blocks publication while settings have unsaved changes and warns before discarding edits. A live scheduled departure must still pass publication checks in both languages with a valid payment schedule after each save. An instructor who opened an older version must review the current one before saving. A rejected save leaves the published offer, deposits and audit history intact. Cancelled and completed trips can be inspected or copied into a new draft.

**Limits.** [Local verification](../superpowers/plans/2027-01-01-trip-publication.md#local-commands) used synthetic trips, suppressed email and isolated builds. Links already cached by a messaging app may retain older previews. With Iris, check a fresh share and an old link on the intended release, compare **Unpublish** with **Close trip** and open an existing diver’s eligible document. The earlier preview remains on port 3100.

**Separate follow-up.** The existing draft deletion action checks that the trip is still an unpublished draft without bookings. It does not check whether a second instructor edited that draft after the first opened it. An audit snapshot is retained on deletion. Check that the draft is current before deleting it.

### 1 January · Finding 17 follow-up

**Decision.** Jeff chose [three days from the moment a seat opens](../superpowers/specs/2027-01-01-trip-waitlist-design.md). Each seat goes to the next waiting diver in order. A decline or expiry passes priority on immediately. If everyone has had a turn, the seat returns to public booking. Normal sales closure still applies. A completed booking follows its ordinary payment schedule.

**What changed.** The old portal lost sight of an interested diver as soon as staff marked the request handled. The new queue stays with the trip. Contacting someone leaves their position and deadline alone. Staff share the private link directly. There is no automatic message. Make sure someone checks for new turns promptly, since the clock continues even when nobody is signed in.

**Instructor steps.** Open **Actions → Waitlist follow-up → View waitlist**. For a diver with **Priority booking**, choose **Copy private link** and send it directly to that diver. Use **Log contact** after reaching out. Use **Record decline** only if the diver gives up their place. The trip retains the list and its history.

**Booking.** A private link and matching email let a guest or member book through the existing flow. The booking transaction checks the current turn and remaining capacity together. Signing up twice with the same address gives one place. On a different browser, reopen the original link after signing in. New members should reopen it after registration. Correcting a guest address to someone already on the list resolves their request. The link grants no account access and guest mailbox ownership still requires separate confirmation.

**Rollout.** Earlier handled enquiries stay in history. Check pre-existing vacancies and open requests with Iris because no reliable opening time is available for those seats. Reopening a withdrawn seat requires a new link. Retain the waitlist audit history during recovery. [Local checks](../superpowers/plans/2027-01-01-trip-waitlist.md#local-commands) do not establish real delivery, release readiness or operator acceptance. On her phone, have Iris share the current link, record a decline and confirm the next diver can book.

### 1 January · Finding 19 investigation

**Before repair.** A local simulation reserved 15 invitation and 15 verification sends in the same hour. The next sign-in hit the shared limit. The instructor check decides who can sign in, but the send limit in `src/lib/invitation-send-budget.ts` treats every verification the same. Booking acknowledgements, overseas documents and Tioman documents also use the provider and bypass that counter.

**Duplicate risk.** In the instructor portal an overseas invoice still showed **Sending** and **Resend** together 25 hours after its attempt. The resend reached the suppressed delivery step in all four English and Simplified Chinese checks at 390 and 1280 px. A missing response cannot tell Iris whether the provider accepted the message. [Resend retains duplicate protection for 24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys). Treat an older unresolved attempt as requiring a delivery check. Never record a second payment to replace an email.

**Historical Resend check, before the Brevo decision.** At 15:52 Malaysia time on 1 January 2027, the [read-only usage endpoint](https://resend.com/changelog/account-usage-api) for the locally configured project key reported 0 of 100 daily and 0 of 3,000 monthly emails used. The [daily limit resets at midnight UTC](https://resend.com/docs/api-reference/rate-limit), 08:00 in Malaysia. This snapshot cannot establish the quota remaining at launch or whether a hosted deployment uses the same account.

**Evidence.** The synthetic budget batch `busy-b1406fb8-8976-478b-b041-dc8b3c6cb42e` rolled back. The four portal fixtures from local run `07efd56d-4c1f-4311-ac39-04d1efbcbcb1` were removed. All 45 table fingerprints matched and 11 triggers remained active on migrated loopback 55433. No real email or hosted change.

### 1 January · Finding 19 follow-up

**Provider change.** Jeff chose [dedicated Brevo delivery](../superpowers/specs/2027-01-01-mail-capacity-design.md) for Okim and reserved Resend for other projects. All six delivery paths use the same transport. The existing Auth.js callback path keeps previously issued links valid until expiry. Missing configuration stops delivery. There is no automatic fallback. Acknowledgement by the provider cannot prove arrival in the inbox.

**Capacity.** The app counts sign-in, registration, booking acknowledgements, guest documents and points invitations together over a rolling day. Ordinary mail stops at 295 attempts. Only sign-in for listed instructors can use the final five up to 300. The existing 30 hourly invitations and verifications have a separate five-attempt instructor allowance. Per-address limits still apply. These are local safeguards. Confirm actual [Brevo capacity](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) and outstanding queues. An external queue may delay a link beyond its 15-minute lifetime.

**If an email is missing.** A definite no-send can be retried after correcting the problem. If the app reports a send limit, wait for capacity. When the outcome is unclear, Iris should check the original provider’s record and the intended inbox. The portal withholds the retry button. A stalled receipt can still block payment correction. While a Tioman invitation is sending, wait to change the diver’s address and reload to check its status. If the send stays unresolved, reconcile it with technical support before proceeding. Never enter the payment again. For a missing points invitation, the diver can use My Okim with the confirmed address before the original deadline.

**Why older records matter.** [Brevo’s duplicate protection](https://developers.brevo.com/changelog/2021/11/10) lasts 15 minutes. It cannot cover earlier Resend attempts. Some historical “failed” records could hide a timeout. New Tioman document failures carry evidence for that specific attempt. Operator actions check the current message before sending. A reply arriving too late cannot overwrite a new decision.

**Release checks.** Follow the [cutover checklist](../../README.md#okim-email). Get Iris’s review of the [privacy wording](../plans/POLICY-IRIS-REVIEW.md) and preserve the v1 record. Verify the sender domain, tracking, visible sender and branding, forwarding destination and remaining quota. A real sign-in link and document delivery check need separate approval. Keep the existing preview and hosted configuration unchanged until then.

**Local evidence.** On the [focused rehearsal](../superpowers/plans/2027-01-01-mail-capacity.md#local-commands) 4 mocked and configuration checks, 23 database checks, 64 unit tests and 25 browser checks passed. The 25 include two additional temporary English page scans. The English and Simplified Chinese portal checks at 390 and 1280 px cover an interrupted invoice, safe retry, throttled claim and a blocked address change. Offline renders also checked Tioman receipts, closed claims and correction history at both widths. Withdrawn receipts and closed claims use historical wording without a retry prompt. No live inbox, real credentials or physical device was used. Lint, type checking, whitespace checks and an isolated production build passed. The build warned about old Browserslist data.

**Cleanup and scope.** All 45 table fingerprints matched and 11 triggers remained active on the migrated 55433 rehearsal. IDs are in the local logs and per-test fixture files. The final browser run used synthetic group `8b976474-66c1-4c79-9909-ea29ec6a6254`. An initial test ran historical registration SQL in a temporary schema and verified its removal on rollback. Subsequent runs excluded it. Automatic approval review blocked a broader financial group as outside the focused scope. The targeted mail checks ran instead. The rehearsal applied no application migration and did not run the shared-service suite, publish policy or send real mail. Port 3100 still serves the earlier build.

**Concurrent branch update.** During the final checks on 1 January, a separate operation committed `64b475b` at 16:42:17 Malaysia time. The local tracking log recorded a push at 16:42:28. The commit covers all 202 previously changed paths and 18 additional paths. All 363 tested files in the app, source, scripts, tests, styles and configuration snapshot matched the commit. This supersedes earlier working-tree labels. No hosted release, environment configuration or inbox result is inferred from the push. The final evidence and branch notes are local follow-up edits.
