# Shared Instructor Portal permissions

**Goal** — Implement the [shared portal decision](../specs/2027-01-01-portal-permissions-design.md) against the existing local checkout.

## Global constraints

- Preserve all existing changes on feature/mobile-first at 16bf32d and the existing service on 3100. No staging, commits, deployment, hosted calls, real sends, secret values, schema changes or migration replay.
- Use only TIOMAN_REHEARSAL=migrated, loopback 55433, isolated synthetic accounts, mail suppressed, one runner. Record synthetic IDs, clean up and verify 45 table fingerprints and 11 triggers.
- Jeff chose a shared portal. Only verified Iris changes global settings or publishes policies. Listed instructors retain existing operational access to diver information, bookings and money, including trip-specific management. Keep existing owner-only protections. Preserve member access to their own records.

## Review focus

Test real permission boundaries, including a stale form, a signed-in user removed from the list and expiry. Avoid a second competing definition of verified Iris. Keep access lists and stored transfer instructions out of non-owner administration payloads and sensitive values out of audit metadata.

---

### Task 1 — Protect server changes and access decisions

**Files** — src/auth.ts, src/lib/registration-owner.ts as needed, src/lib/trip-actions.ts, src/lib/policy-actions.ts, shared instructor access functions, tests/financial-workflow-db/portal-permissions.cjs and affected direct fixtures.

- [x] Reproduce unauthorized settings and policy changes with guarded action tests. Cover every global key, all three policy kinds, peers, customers, unverified and missing identities, positive Iris and preserved ordinary operations.
- [x] Require existing verified owner identity before any global settings or policy write. Keep immutable publication and audit atomic, including non-points settings. Preserve existing actor and event semantics. Test rollback after an audit failure and exclude sensitive values. Protect publication concurrency. Keep ordinary trip editing shared.
- [x] Resolve instructor privilege on a current verified database session and current allowlist. Preserve environment plus stored union with normalized addresses. Never grant based solely on a persisted role. Keep sign-in eligibility and existing owner protections. Prevent a stale edit from undoing a removal using an atomic comparison of the stored list. Permit an explicit empty list when safe, reject missing or malformed input and owner self-lockout, and avoid copying deployment addresses into storage automatically. Give the UI a recoverable result for stale, invalid or self-removing changes.
- [x] Run focused database regressions, including existing registration, manual awards, Tioman earnings and redemption actions. Report the interface to Task 2. Legacy service-backed tests are syntax checks only.

### Task 2 — Limit the editor and verify real sessions

**Files** — app/(site)/portal/page.tsx and portal/policies/[kind]/page.tsx, src/components/portal-view.tsx and portal-settings.tsx, affected styles, tests/tioman/portal-permissions.spec.ts and existing local settings fixtures. Use the Task 1 report.

- [x] Reproduce the current visibility and route gap with isolated production-mode Chromium. Use real guarded local sessions, including a peer, owner, customer and expired session. Test both languages at 390 and 1280 px. Use existing style and accessible feedback. Verify English has no unexpected CJK.
- [x] Restrict Settings tab, hashes, policy editors and administration data to verified Iris. Do not serialize administrator lists, policy editor metadata or raw payment configuration to peers. Keep operational points information needed in Money. Test Actions, Trips, Money, existing private controls and a direct editor URL.
- [x] Separate read-only deployment access from the stored list. Explain overlap and real removal. Show usable stale, invalid and self-lockout feedback. Test editing, clearing, failed save, a removed instructor with an existing session, retained deployment access and session expiry. Preserve existing role-aware tests and use the actual owner fixture for editor tests.
- [x] Check screenshots in both languages on phones and desktop, inspect payloads, verify cleanup and record evidence. No hosted tests or physical rehearsal.

## Local checks

Run focused database, browser and unit regressions serially. Verify lint, TypeScript, build in an isolated temporary copy, whitespace, preserved work, fingerprints and 3100. Update status and the launch report, including what remains for the pilot.

### Local commands

Use Bash or Zsh in the repository root. The [migrated rehearsal](../../../README.md#overseas-guest-rehearsal) verifies the target on each new connection. Run one suite at a time. Browser tests run on a temporary build and port with mail suppressed.

```sh
TIOMAN_REHEARSAL=migrated ./node_modules/.bin/tsx --test --test-concurrency=1 tests/financial-workflow-db/{portal-permissions,diver-directory,manual-points-actions,manual-points-accounting,booking-privacy,enquiry-consent,tioman-sales-mode,registration-access,registration-invitations,tioman-public-roster,tioman-first-verification,tioman-booking,tioman-organiser-management,payment-evidence,payment-history,overseas-corrections,tioman-corrections,overseas-payment-guard,overseas-guest-claims,tioman-money,tioman-class,tioman-rewards,tioman-redemption,tioman-documents,tioman-refunds,tioman-portal}.cjs
env -u NO_COLOR TIOMAN_REHEARSAL=migrated TIOMAN_BROWSER_BUILD=1 ./node_modules/.bin/playwright test -c playwright.tioman.config.mjs portal-permissions.spec.ts points-settings.spec.ts public-contact-settings.spec.ts registration-invitations.spec.ts manual-points.spec.ts payment-corrections.spec.ts harness.spec.mjs calendar.spec.mjs member-identity.spec.ts money-completion.spec.ts organiser-roster.spec.ts overseas-guest.spec.ts
./node_modules/.bin/playwright test -c playwright.payment-unit.config.mjs --output "$(mktemp -d)"
npm run lint
./node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

### Before the change

The baseline Chromium run used two synthetic users in separate sessions. Both received editable payment instructions and the instructor list. Only the owner saw Divers. Neither test saved settings. The server checks then reproduced a peer changing global settings and publishing a policy, and a payment setting surviving an audit error. Existing sessions already lost their instructor role after removal from the last access source.

### Verification scope

- **Authorisation.** Exercise the real database session callback. Test current verification, current access on either list, a stored instructor role alone, an absent owner binding, a different instructor, a member and an expired session. Verify the peer can edit a trip. Deny administration even when the caller bypasses the page.
- **Changes.** Verify an invalid list, the owner's last address and a stale edit all leave access unchanged. An explicit empty list is safe when the owner still has deployment access. Check that audit failure rolls back writes, audit metadata excludes addresses and receiving instructions, and concurrent publications keep separate versions.
- **Browser.** Inspect Actions, Trips and Money, the missing private controls, HTML, server-rendered component data, hash links and the policy editor. Check English and Simplified Chinese at 390 and 1280 px. Test error feedback above the fixed phone navigation, stale drafts across unrelated saves, removal on the same signed-in session, and continued access to a member's own account. An expired save and an invalid public contact number deliberately trigger server errors.
- **Limits.** These checks do not establish who is actually on either live list. Access removal cannot erase information already displayed. Before real use, Iris needs to review the intended release account, every approved operator and both lists. A change to site configuration requires separate approval.
- **Older tests.** The M5 policy browser tests pick the first deployment address and the shared preview tab test uses a demo account. Neither establishes ownership. They write sessions or tokens through a service connection and were excluded. Before using them again, make their owner cases select a verified test owner in an isolated environment. The legacy trip lifecycle test and its local payment helper received syntax checks only.

### 1 January 2027 evidence

The initial integrated run passed 206 database checks and 56 payment unit tests. Chromium passed all 51 selected project journeys and two extra English text scans of the portal and My Okim. These scans used the M6 assertions with temporary local sessions, excluding the original service-backed setup. No tests were skipped or retried. Reviewed the owner and instructor views, including invalid input, at both widths in both languages. Lint, TypeScript, whitespace and an isolated production build without environment files passed. The build reported an existing Browserslist data age advisory.

The database fixtures used `p18-iris`, `p18-peer`, `p18-member`, `p18-deployed` and trip `p18`. Concurrent synthetic publications `POL-TERMS-001` through `POL-TERMS-003` and their audits were removed after the run. The integrated browser run used `b8f18627-cff7-408e-9ae6-97fd8da7117f`, recording individual synthetic IDs with the tests. All 45 tables matched the starting counts and ordered row fingerprints after each suite. All 11 triggers remained enabled. Port 3100 retained its original process.

**Final review.** Two tests were strengthened. Two simultaneous first saves from Iris's account now demonstrate exactly one saved list, one stale response and one audit. The peer's first policy response redirects to the portal and contains no policy author marker. Independent review accepted both fixes. Application code was unchanged after the integrated run.

During a deliberately failing test, a temporary override also suppressed a transaction commit. Two synthetic rows remained. The exact test setting and audit were removed and the baseline verified. Repeating the failure with only the lock disabled caught the incorrect second save and cleaned up automatically. No overrides remain. The final run passed all 206 database checks and all six updated permission journeys under browser run `80d01340-8c7f-4e7a-8a1e-5c4aff7be333`. Both runs restored the 45 table fingerprints and all 11 triggers. Lint and TypeScript passed again.
