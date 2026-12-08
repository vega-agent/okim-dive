# Okim Dive

Bilingual dive website and booking application for Iris’s Okim Dive business. The application uses Next.js 16 App Router, React, TypeScript, Neon Postgres with Drizzle, Auth.js email sign-in, and Resend. Payments happen externally; Iris records and verifies them in the instructor portal.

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

Public routes include `/`, `/about`, `/courses`, `/trips`, `/trips/[slug]`, `/gallery`, `/contact`, and policy pages. `/book` redirects to the trip list. At `/book/[tripSlug]`, a diver can reserve a scheduled overseas departure as a guest or sign in as a member. Eligible guests later verify their booking email in `/myokim` to claim points. `/portal` and its trip/policy editors require instructor access. Iris manages registration invitations under **Portal → Divers**. Invited divers use the personal or capped link and verify their email before opening My Okim or returning to checkout. Invoice and receipt routes require authorization.

## Local development

Use the existing `.env.local` in an established checkout. For a fresh checkout, copy `.env.example` to `.env.local` and configure credentials privately. Never commit credentials or runtime payment instructions. DB-backed routes require a configured database; this repository does not provision an isolated database automatically.

```sh
npm ci
AUTH_URL=http://localhost:3100 OKIM_DISABLE_EMAILS=1 npm run dev -- -p 3100
```

Port 3100 is the shared owner-review preview. Check for an existing server before starting or rebuilding it. `AUTH_URL` and the browser hostname must agree. The suppression flag works only with a localhost/127.0.0.1 `AUTH_URL`; it suppresses outgoing mail and hold sweeps, but does **not** make database writes safe or isolated.

For a local production build, run `npm run build` followed by `npm run start -- -p 3100` with the same environment, only in a coordinated quiet window. An isolated build directory prevents `.next` collisions; it still shares the configured database unless explicitly configured otherwise.

## Overseas guest rehearsal

Iris uses **Record payment** for the deposit and subsequent transfers. Each guest payment or refund queues a receipt to Iris for forwarding. After the trip ends and the balance is settled, **Mark completed** queues the invoice to Iris and, for an eligible guest, a targeted invitation to the booking email. Iris can inspect the messages and resend from **Portal → Trips → All bookings → Past → Guest emails**. The verification deadline is one calendar month from individual completion in Malaysia time, inclusive.

Use the guarded disposable PostgreSQL 17 database `okim_tioman_rehearsal` on loopback port 55433. A fresh rehearsal starts with the [staged-payment baseline and Tioman booking and sales-mode migrations](docs/reports/TIOMAN-PLAN-1-LOCAL.md#reproducing-the-local-checks), followed by the [finance](src/db/migrations/20261203_tioman_finance.sql), [rewards](src/db/migrations/20261203_tioman_rewards.sql) and [overseas guest](src/db/migrations/20261206_overseas_guests.sql) migrations, in that order. Finish with the [registration migration](src/db/migrations/20261207_registration_invitations.sql), the [Tioman documents migration](src/db/migrations/20261207_tioman_documents.sql), the [Tioman claim invitation migration](src/db/migrations/20261207_tioman_claim_invitations.sql), and the [organiser roster migration](src/db/migrations/20261208_tioman_organiser_rosters.sql). Apply each migration once to the disposable target.

From the repository root, run these checks sequentially with the local database running. The rehearsal supplies a synthetic forwarding mailbox and activation setting. The browser harness uses an isolated build, selects an ephemeral port and suppresses outgoing email. It leaves port 3100 available for Iris.

```sh
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs
./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/overseas-guest-claims.cjs tests/financial-workflow-db/tioman-sales-mode.cjs
TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs overseas-guest.spec.ts public-booking.spec.ts rewards.spec.ts --grep 'individual points|ordinary departure|Tioman graduate redemption en 390'
```

The forwarding mailbox, reward activation setting and recorded local results are documented in [project status](docs/STATUS.md#overseas-guest-booking).

## Public trip catalogue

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
