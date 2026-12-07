# My Okim registration invitations — session handover

## Current handoff — hosted migration, 7 December 2026

The workflow is settled and the feature is implemented locally. Start the next session in the existing main checkout with `git status -sb`, [STATUS](../STATUS.md) and the [hosted rollout notes](MY-OKIM-REGISTRATION-IMPLEMENTATION-PLAN.md#local-delivery-and-hosted-rollout). The migration SQL is untracked at this handoff. Keep the other local changes intact and port 3100 available for Iris.

Review [20261207_registration_invitations.sql](../../src/db/migrations/20261207_registration_invitations.sql) for the existing Neon database used by the protected Iris pilot. Its reviewed SHA-256 is `c1c08a87791d33b9fe418d548283b142671701aaa2a86fcee9eabb6f5bfe6758`. First confirm the project, branch, database, previous overseas guest migration and presence or absence of the three new tables read-only. If any are already present, compare their definitions before proceeding. Present the exact SQL, recovery point and data treatment for Jeff’s approval before a hosted write.

The single transaction creates `registration_invitations`, `registration_challenges` and `registration_joins` with their constraints and indexes. Existing users, bookings, payments, rewards and policies require no backfill or cleanup. The guest directory reads existing records for both deadlines and adds no migration. After approved application, verify the schema and empty new tables, then record the result in STATUS. Deployment, environment changes and real sends have separate approval gates.

## Historical workflow handover — 6 December 2026

## Task and starting point

Give Iris a way to invite divers to become My Okim members before they book or complete a trip. A diver should understand who invited them, how to verify their own email, and where to go afterwards. Iris should be able to see whether an invitation still works and close it when needed.

At handover the primary checkout is on `main` at `292a71c` with substantial uncommitted and untracked release work. Start with `git status -sb`, the repository working rules, [STATUS](../STATUS.md), and [MVP-SPEC decision 51](../design/MVP-SPEC.md). Preserve that work and port 3100 for Iris. The protected Vercel pilot uses the existing Neon database. Instructor sign-in and saving draft trip TRP-002 were verified. All three published policies are v1 pending Iris’s review. The improved booking-field guidance is local. This handover adds documentation only.

## Requirements already agreed

| Situation | Expected behaviour under decision 51 |
| --- | --- |
| Iris invites one person | Target a single email address. Iris can also issue a targeted invitation from a roster entry. The recipient verifies that address. |
| Iris invites a group | Create a shareable link with a maximum number of new verified accounts. Each diver verifies their own email. |
| A recipient opens a link or asks for an email | A visit, a send, a retry and an abandoned verification consume zero places. Check eligibility before sending verification mail or creating signup records. |
| Someone completes registration | Only a successful first verified registration consumes one place. Two people competing for one remaining place cannot both take it. Repeated verification cannot consume a second place. |
| Iris manages an invitation | Show usage, let Iris set expiry and close the invitation early. Apply per-invitation and site-wide sending limits. |
| A member or instructor returns | Preserve ordinary sign-in and the existing role. An invitation creates an ordinary diver membership. |
| A guest books or has a points entitlement | Guest checkout remains available. A registration invitation carries zero points by default. Separately earned entitlements follow their existing verification, activation and expiry rules. A Tioman activity booking link has a different purpose. |

## What exists today

- There is no standalone invitation-management page, generic capped registration link or roster issuance control. **Portal → Trips → All bookings → Past → Guest emails** shows delivery and resend controls for eligible overseas completion messages. It cannot invite a new diver on demand.
- [Shared Auth.js configuration](../../src/auth.ts) checks instructor eligibility, previously verified members and eligible guest/Tioman claims. [My Okim and Portal sign-in](../../src/lib/account-sign-in-actions.ts) and [checkout sign-in](../../src/lib/booking-actions.ts) have separate entry actions. Trace the verification callback as well as both forms. [Customer provisioning](../../src/lib/customers.ts) and the existing verification-time claims are relevant to deciding when membership succeeds.
- [Mail budget](../../src/lib/invitation-send-budget.ts) currently limits attempts per recipient and across the site. It does not count sends against an individual invitation. [Overseas claims](../../src/lib/overseas-guest-claims.ts) and [Tioman rewards](../../src/lib/tioman-rewards.ts) already govern earned points. Existing invitation delivery records in [the schema](../../src/db/schema.ts) represent guest correspondence, not general registration capacity.
- Vercel separately controls who may enter the protected pilot. A My Okim invitation grants no Vercel access. For rehearsal, use an authorised test viewer and a separate diver identity so the instructor’s existing membership cannot mask a first-registration failure.

## Brainstorm the real workflow with Jeff and Iris

**First question:** “Think of the next diver you’d invite before they book. Where are you talking to them, and what would you like to do from there?” Let the answer establish the starting point. Then walk through one named diver, followed by a WhatsApp group with one place left. Ask one concrete question at a time.

| Walkthrough | Decisions still needed |
| --- | --- |
| Create and share | Where would Iris look for Invitations in the portal? From a roster, which participant and email should be prefilled? For each invite type, should Iris copy a link into WhatsApp, send an email from Okim, or choose? What confirmation does she need? |
| Set limits | What expiry default, displayed timezone and group cap suit Iris? May she change a live cap or expiry, reopen a closed link, or issue a replacement? What should happen to a verification email already sent when Iris closes the link or the final place is taken? |
| Join | What does a diver see before sharing their email? Which profile details can wait? After verifying, should they land in My Okim or resume checkout? Walk through a forwarded targeted link, a mistyped email, and an existing member opening an invite while signed in to a different account. |
| Recover | What should a diver do when a link is expired, closed, full, already used, or verification mail fails? Decide the English and Chinese guidance and when to contact Iris. Avoid exposing somebody else’s email or membership. |
| Manage | Which details actually help Iris: label, intended recipient, places used/remaining, expiry, send status or verified registrations? Who may see names? How should she correct a wrong recipient or replace a link already shared? Which actions need a history? |

Play back Iris’s and the diver’s journeys in plain language. Compare two or three workable ways for Iris to issue and share invitations, record the chosen approach and unresolved questions, then agree the workflow before preparing the implementation plan. Portal location, URL, tables, limits and delivery defaults are open design choices.

## Evidence the implementation will need

1. **Iris and the diver:** create each invitation type, share it using the agreed channel, verify a new address, reach the intended destination and see the correct usage in the portal. Exercise roster issuance and the ordinary member return path.
2. **Counting and recovery:** test two distinct recipients attempting the last place concurrently, the same email using two invitations, a repeated callback, an abandoned verification, expiry and early closure. Verify that membership creation and usage stay consistent even after a retry or failure.
3. **Permissions and privacy:** only instructors can issue or close invitations. A forwarded targeted link grants no access for a different email. A group recipient cannot see who else joined. Avoid storing raw invite or verification secrets in logs. Test per-invite, recipient and site send limits, including provider failure.
4. **Existing journeys:** verify guest checkout, returning-member and instructor sign-in, eligible overseas and Tioman claims, and zero points for ordinary registration. Use inert fixtures, suppressed mail and disposable local Postgres. Check both languages on desktop and mobile, including keyboard use and actionable error messages.
5. **Hosted rollout:** present the exact additive schema/data changes before any shared Neon write. Preserve users, bookings, historical awards and v1 policies. Identify which build will ship from the dirty checkout and how an invitation reaches the protected pilot. Keep shared-service testing, real sends and deployment within their existing owner-approved scope.

## Paste into the new session

> Work on My Okim registration invitations for Iris. Start with git status, docs/STATUS.md and docs/plans/MY-OKIM-REGISTRATION-HANDOVER.md. Read MVP-SPEC decision 51. Begin by brainstorming Iris’s actual workflow with me, one question at a time. Walk through a named diver, a group link with one place left, and what happens when something goes wrong. Preserve guest checkout, returning-member sign-in and the separate points-claim flows. Once we agree the workflow, write the design and implementation plan. Keep port 3100 available and preserve the existing work on main.
