# Okim Dive

Bilingual dive website and booking application for Iris’s Okim Dive business. The application uses Next.js 16 App Router, React, TypeScript, Neon Postgres with Drizzle, Auth.js email sign-in and Brevo. Payments happen externally. Iris records and verifies them in the instructor portal.

## Start here

- [Current status and outstanding work](docs/STATUS.md)
- [Agent rules](AGENTS.md) and [implementation checklist](CLAUDE.md)
- [MVP specification and decision history](docs/design/MVP-SPEC.md)
- [Design system](docs/design/DESIGN-SYSTEM.md), [brand guide](docs/design/BRAND-GUIDE.md), and [content direction](docs/design/OKIM-DIVE-VIBE.md)

## Application map

| Location | Purpose |
|---|---|
| `app/(site)/` | Public pages, booking, My Okim, instructor portal, invoices and receipts |
| `app/api/` | Auth.js and protected hold-sweep endpoint |
| `src/components/` | Shared public, diver and instructor UI |
| `src/lib/` | Server actions, booking/payment rules, translations and email |
| `src/db/` | Drizzle schema, HTTP reads and transactional connection |
| `styles/`, `public/assets/` | Shared visual system and served assets |
| `tests/` | Playwright public-page and database-mutating scenarios |
| `scripts/` | Seed, maintenance and historical static verification tools |
| `legacy-static/`, `data/trips/` | Historical site and trip seed material, not the live application |
| `docs/plans/` | Feature designs, implementation plans and dated verification records. See [current status](docs/STATUS.md) for remaining work. |

Public routes include `/`, `/about`, `/courses`, `/trips`, `/trips/[slug]`, `/contact`, and policy pages. `/book` redirects to the trip list. At `/book/[tripSlug]`, a diver can reserve a scheduled overseas departure as a guest or sign in as a member. Eligible guests later verify their booking email in `/myokim` to claim points. `/portal` and its trip editors require instructor access. Only Iris can open policy editors and manage registration invitations under **Portal → Divers**. Invited divers use the personal or capped link and verify their email before opening My Okim or returning to checkout. Invoice and receipt routes require authorization.

## Local development

Use the existing `.env.local` in an established checkout. For a fresh checkout, copy `.env.example` to `.env.local` and configure credentials privately. Never commit credentials or runtime payment instructions. DB-backed routes require a configured database; this repository does not provision an isolated database automatically.

```sh
npm ci
AUTH_URL=http://localhost:3100 OKIM_DISABLE_EMAILS=1 npm run dev -- -p 3100
```

Port 3100 is the shared owner-review preview. Check for an existing server before starting or rebuilding it. `AUTH_URL` and the browser hostname must agree. The suppression flag works only with a localhost/127.0.0.1 `AUTH_URL`; it suppresses outgoing mail and hold sweeps, but does **not** make database writes safe or isolated.

For a local production build, run `npm run build` followed by `npm run start -- -p 3100` with the same environment, only in a coordinated quiet window. An isolated build directory prevents `.next` collisions; it still shares the configured database unless explicitly configured otherwise.

### Okim email

Use a dedicated Brevo account for Okim. Configure `BREVO_API_KEY` privately and set `BREVO_FROM_EMAIL` to the verified sender. `BREVO_FROM_NAME` defaults to Okim Dive. `IRIS_DOCUMENT_EMAIL` is the separate destination for guest documents. The Auth.js route ending in `/callback/resend` keeps existing links valid. The name is historical. All new mail uses Brevo exclusively.

- **Local checks** use mocked responses or the loopback suppression flag above. Never depend on an invalid domain to stop a send. Do not run old live canaries.
- **Before a release** confirm [domain authentication](https://help.brevo.com/hc/en-us/articles/16045394674066-Troubleshooting-Domain-authentication), sender identity, tracking settings for private links, [branding and daily capacity](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) and Iris’s forwarding mailbox. Review outstanding mail with the original provider. A queued sign-in email can arrive after its 15-minute link expires.
- **During a separately approved cutover** remove obsolete Resend credentials from Okim’s target environment. Leave other projects alone. Get separate approval for live delivery tests. Check an actual inbox, single-use sign-in and guest document routing. API acceptance alone cannot confirm delivery.
- **If mail fails** pause rollout. Check the original delivery record before sending again. Never create another payment or booking to replace an email. Keep mail disabled on any rollback to a build that uses Resend. See the [delivery rules](docs/superpowers/specs/2027-01-01-mail-capacity-design.md).

### Pilot portal permissions

The [shared portal](docs/superpowers/specs/2027-01-01-portal-permissions-design.md) uses a verified account and the current instructor list. `OKIM_REGISTRATION_OWNER_USER_ID` must identify Iris's verified, listed account in the target database. Without that match, nobody can change global settings or publish policies. Instructors can still manage individual trips, see booking details and handle money.

`AUTH_INSTRUCTOR_EMAILS` and the list saved by Iris both grant access. An address present in both keeps access after removal from only one. Review both sources before a pilot. Keep the deployment list limited to approved fallback accounts. Changing deployment configuration requires a separate release decision.

### If a member books as a guest

Before the first payment, a listed instructor can [link an eligible guest reservation](docs/superpowers/specs/2027-01-01-guest-member-recovery-design.md) to the verified My Okim account matching the booking address. Check the request and identity directly with the diver. If the address is wrong, correct it first. If the member name is missing, ask the diver to save it in **My Okim → Profile** and reopen **Link member**.

Linking gives that member access to the booking and eligible documents. The seat and booking reference stay the same. Apply any eligible points separately before taking payment. If a payment has already been recorded, leave the booking in place for Iris to review.

## Public link previews

Set `OKIM_PUBLIC_ORIGIN=http://localhost:3100` before building and running a local preview. At launch, use the owner-approved HTTPS origin without a path or query. Leave it unset on protected deployments. Without a valid origin the public pages still provide titles and descriptions, but omit canonical links, social URLs and image URLs. Sign-in settings and request headers never supply the public address.

The build creates five 1200 × 630 JPEGs from the public watercolours. Published departures use the Trips image. Shared text is in English because the visitor’s language choice lives in their browser. The [metadata tests](tests/tioman/public-metadata.spec.mjs) use the isolated Tioman harness.

## Overseas guest rehearsal

Iris uses **Record payment** for the deposit and subsequent transfers. Each guest payment or refund queues a receipt to Iris for forwarding. After the trip ends and the balance is settled, **Mark completed** queues the guest invoice to Iris.

Guest and member bookings follow [one overseas earning rule](docs/superpowers/specs/2027-01-01-overseas-points-design.md). The trip’s **Points rate** converts payment currency to ringgit. **RM spent to earn 1 point** determines the award for both groups. For example, if a payment converts to RM450 and RM3 earns one point, it earns 150 points.

For a positive award, a matching verified account at the confirmed guest address receives credit immediately. Other eligible guests get an invitation to verify their booking email within one calendar month of individual completion, inclusive in Malaysia time. Iris can inspect the messages and resend from **Portal → Trips → All bookings → Past → Guest emails**. A resend keeps the original deadline.

When a message needs review, check the original provider’s log and the intended inbox. If delivery is still uncertain, leave the message on hold. Confirm the correct diver and current document before forwarding. If an invitation is missing, an eligible diver can still verify the confirmed address through My Okim within the original window. Never re-enter a payment to generate another email.

The [test harness](tests/support/tioman-local.cjs) uses two fixed databases on local PostgreSQL 17 at `127.0.0.1:55433` with the `okim_payment_test` role. The isolated browser server checks that it shares the fixture database, selects an ephemeral web port and suppresses mail. It leaves port 3100 available for Iris.

| `TIOMAN_REHEARSAL` | Database | Use |
|---|---|---|
| `migrated` | `okim_tioman_migrated` | Finance, constraints, guest claims and rewards |
| `demo` or unset | `okim_tioman_rehearsal` | Existing sample trips and checkout review |

### Migrated database

Only if the migrated database is absent, run `sh scripts/setup-tioman-rehearsal.sh --create` from the repository root with the local cluster running. The role needs permission to create databases. The [setup script](scripts/setup-tioman-rehearsal.sh) starts from the staged-payment schema at `18b555d`, applies the subsequent SQL files in dependency order and stops if the database already exists. A successful setup leaves one instructor and the public WhatsApp setting. A current Drizzle schema export skips the SQL triggers, some checks and the seed records.

Run these checks sequentially in Bash or Zsh. Startup verifies the first-verification function and trigger, the ten finance triggers and the instructor. The rehearsal supplies its own forwarding mailbox.

```sh
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 \
  tests/financial-workflow-db/overseas-guest-claims.cjs \
  tests/financial-workflow-db/tioman-{first-verification,money,refunds,documents,class,rewards,reward-identity,claim-invitations,redemption,sales-mode}.cjs
TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test \
  -c playwright.tioman.config.mjs overseas-guest.spec.ts public-booking.spec.ts rewards.spec.ts \
  --grep 'individual points claim|Tioman graduate redemption|ordinary departure'
```

### Existing demo only

If the demo has the verification columns but lacks **both** the function and trigger, run `TIOMAN_REHEARSAL=demo node scripts/repair-tioman-verification.cjs --apply`. The [repair](scripts/repair-tioman-verification.cjs) installs only those two objects in one transaction. It refuses partial or conflicting definitions and stops if verified users need historical dates. Never replay the rewards migration against an existing database.

The forwarding mailbox, overseas claim rules and recorded local results are documented in [project status](docs/STATUS.md#overseas-guest-booking).

## Public trip catalogue

Cancelling or completing a whole trip [removes it from public view](docs/superpowers/specs/2027-01-01-trip-publication-design.md). Old trip and booking links lead visitors back to current trips. Instructors and divers keep access to their records and eligible documents. Changing one diver’s booking leaves the listing in place. Full trips can still take waitlist requests. Departed trips stay visible with booking closed.

When a seat opens, the [first diver on the waitlist](docs/superpowers/specs/2027-01-01-trip-waitlist-design.md) has 72 hours to book. Iris or another listed instructor shares the private link directly. The clock starts when the seat opens, so send it promptly. A decline or expiry gives the next diver their turn. When the list runs out, the seat returns to public booking. A completed booking follows the usual payment schedule.

Save trip settings before publishing. Keep both languages and the payment schedule complete on a published departure. To work on an incomplete version, choose **Unpublish** in trip settings before editing. **Close trip** marks the trip complete. If another instructor saved changes, copy any unsaved text, reload the trip and check the latest version before trying again.

Trips and Contact read published database listings and exclude historical demos. A database outage leaves the general enquiry choices available. The normal trip bootstrap loads only the on-request Tioman listing. For a deliberate local demo, `node scripts/seed-trips.ts --local-demo` uses the attested loopback rehearsal database. The public app has no bundled trip fallback. Dispose of the local demo database after use.

Contact reads its public WhatsApp number from Portal → Settings → Public WhatsApp. The [initial setting](src/db/migrations/20261208_public_whatsapp.sql) installs the owner-approved number in an empty setting and preserves subsequent edits. Saving a blank number hides the public link.

## Validation and service limits

For local static checks:

```sh
npm run lint
npx tsc --noEmit --incremental false
git diff --check
```

Build and rendered EN/CN desktop/mobile checks are required for application changes. `npm run test:ui` runs Playwright, including shared-database mutations; it is **not** a harmless smoke command. Full-suite execution requires Jeff’s go-ahead, a quiet window and one runner. Use targeted tests, token-insert sign-in, suppressed sends and fixture cleanup under the rules in [AGENTS.md](AGENTS.md). Do not invoke seed/reset scripts or `db:push` as routine setup.

Commit, push, merge and deployment require Jeff’s explicit authorization. Historical screenshots and passing-test reports do not establish current release readiness.
