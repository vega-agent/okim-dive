# Dedicated Brevo mail implementation plan

> Use Superpowers subagent-driven development, a fresh implementer and independent review for each task.

**Goal** — [Move all Okim mail to Brevo](../specs/2027-01-01-mail-capacity-design.md) while protecting instructor access and preventing duplicate retries.

**Architecture** — A small server-only transport using fetch, a locked PostgreSQL budget in the existing audit log and the existing Auth.js email flow and outbox rows. No new hosted services.

## Global constraints

- Jeff explicitly chose Brevo for Okim. Resend belongs to other projects. Preserve the dirty tree at 16bf32d including prior local repairs and port 3100. No git writes, real mail, external calls, deployments, database migrations, credential edits or normal builds. Do not touch the existing .next or node_modules. Only local package manifest/lock edits.
- Tests must use mocked fetch for provider behavior, or loopback suppression. Run only the attested TIOMAN_REHEARSAL=migrated target at 55433 through the guarded wrapper. One runner, generated IDs, cleanup even on failure, 45 fingerprints and 11 triggers. Never run shared, hosted, canary or legacy record-payment suites.
- Retain all role checks, single-use 15-minute secure login, neutral public responses, guest privacy, verified registration, immutable payment evidence and manual waitlist outreach. No send to infer delivery. Protect secrets.

## Review focus

1. No accidental request to Resend. Fail closed on missing configuration. Preserve existing sign-in links and database identity.
2. Race-safe capacity across all sends. Do not allow recipient or browser-controlled instructor priority. Never undo a payment for an email failure.
3. Protect old and new ambiguous attempts from replay across providers and beyond the Brevo key lifetime. Confirm operator copy reflects actual status.

### Task 1 — Switch the six email paths and protect sign-in capacity

**Files** — src/auth.ts, src/lib/{brevo-mail,invitation-send-budget,registration-mail,booking-actions,emails,overseas-guest-mail,tioman-document-mail,tioman-claim-mail}.ts, related sign-in/registration actions and auth route if necessary. Update .env.example, package.json, package-lock.json, tests/support/tioman-local.cjs and related transport stubs including tests/sign-in-email.cjs. Add tests/financial-workflow-db/mail-capacity.cjs and focused mock coverage.

- [x] Reproduce wrong provider calls and instructor lockout with failing local tests. Verify the existing paths for verification, registration, booking, overseas and Tioman.
- [x] Replace the SDK and Resend-specific Auth.js provider with one Brevo transactional REST transport and a custom Auth.js email configuration. Preserve callback compatibility and guard old registration callbacks. Use BREVO_API_KEY and dedicated BREVO_FROM_EMAIL, optional BREVO_FROM_NAME defaulting to Okim Dive. Require explicit sender, successful response with messageId, bounded timeout, no redirects, safe error mapping, no real credentials. Retain local suppression. Remove Resend dependency without mutating installed modules. Fix mock-only test safety and unsetting secrets in local harness.
- [x] Enforce server-side instructor sign-in priority and atomic rolling limits as specified. Check coverage for ordinary requests, rate limits under contention, documents and acknowledgements. Keep payment and booking commits independent. Avoid double-counting. Keep already protected sending payment receipts blocked. Expose accepted, known no-send and ambiguous outcomes to Task 2.
- [x] Verify transport mocks and guarded capacity, existing registration, booking and document tests, lint and type check. Report exact contract and any remaining Task 2 work.

### Task 2 — Stop unsafe retries and guide Iris

**Files** — src/lib/{overseas-guest-mail,tioman-document-mail,tioman-claim-mail,portal-actions,overseas-guest-identity}.ts, related selectors, actions and portal components, tests/financial-workflow-db/mail-retries.cjs, tests/tioman/mail-review.spec.mjs or equivalents.

- [x] Start with failing tests for old stalled mail, new ambiguous responses, expired duplicate protection, late responses and duplicate operator actions. Inspect existing English and Chinese screenshots.
- [x] Prevent blind retries on all ambiguous overseas and Tioman paths, including previous provider attempts. Preserve receipt correction protection and exact state transitions. Only permit provably safe delivery attempts. Distinguish a provider acknowledgement, suppressions, known failure, throttling and a need to check logs. Protect genuine intentional resends against stale state and simultaneous clicks. Keep ordinary guest claim, wrong-address, deadline and operator rules.
- [x] Verify the portal in English and Simplified Chinese at 390 and 1280 px. Check that a lost acknowledgement cannot duplicate a payment, receipt or invitation. Verify guarded database and browser regressions, lint, types and cleanup.

## Closing checks

- [x] Update operational docs and reconcile obsolete provider references. Keep preflight and acceptance separate.
- [x] Combined guarded verification, mock transport and sign-in, unit, static checks, isolated build and whitespace checks. Expect all selected checks to pass and all fixture evidence restored.
- [x] Independent final review of the complete finding. Preserve uncommitted work and evidence.

### Local commands

Run one check at a time from the repository root in Bash or Zsh. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) uses a disposable build and verifies the database on connection. Use a separate temporary directory for the production build to leave port 3100 unchanged.

```sh
node --unhandled-rejections=strict --import tsx --test tests/sign-in-email.cjs
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 --test-skip-pattern='migration preserves' tests/financial-workflow-db/{mail-capacity,mail-retries,tioman-documents,tioman-claim-invitations}.cjs
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs mail-review.spec.mjs overseas-guest.spec.ts registration-invitations.spec.ts guest-member-recovery.spec.ts
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

**Checks on 1 January.** The commands above cover 4 transport and configuration cases, 23 mail database checks, 64 unit tests and 23 isolated production-mode browser cases. Two temporary English portal and My Okim scans brought the browser total to 25. Additional offline synthetic render checks covered correction history, closed claims and the Tioman document list in both languages at 390 and 1280 px. The correction dialog was not submitted in that check.

A local simulation first reproduced instructor lockout and an unsafe duplicate after 25 hours. Later tests failed on stale revisions, a paused claim sent during an address change, an incorrect throttle notice and early fixture cleanup. The focused checks passed after repair. Temporary local evidence is in `/private/tmp/okim-p19.iewjcE` in the fixed-db, final-mocks, fixed-ui, unit, closed, fixed-static and fixed-build logs and fixed-ui fixture files. The mocked sign-in rejection deliberately prints a generic delivery error. The isolated build warned about old Browserslist data. The [repair record](../../reports/2026-12-30-launch-readiness.md#1-january--finding-19-follow-up) identifies the rollback-only schema test, excluded suites and live acceptance gates.
