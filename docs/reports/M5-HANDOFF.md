# Okim Dive implementation handoff

Updated 2026-11-23. The original M5-only handoff described the 2026-11-20 state and is superseded by this continuation guide. Historical details remain in Git history and OPC; old test counts, fixture counts and provider observations are not current checks.

Start with [current status](../STATUS.md), then [AGENTS.md](../../AGENTS.md), [CLAUDE.md](../../CLAUDE.md) and the relevant [MVP decisions](../design/MVP-SPEC.md). Read design references only as required by the task.

## Continuation contract

1. Inspect the working tree and root ownership/sibling notes. Preserve uncommitted work; coordinate access to the shared preview and database.
2. Identify the approved scope. Current portal decisions run through #46; the multi-deposit flow remains a draft with unresolved choices, despite its pricing UI already existing.
3. Validate surgically under the external-service rules. Do not run a full suite, rebuild a shared preview during another run, or seed/reset the database as routine onboarding.
4. Record what changed, actual checks performed and remaining gaps. Jeff’s visual review gates UI acceptance; commit/push/deploy still require his explicit go.

## Superseded M5 assumptions

- Unpaid bookings have a 14-day soft hold capped at departure; “unpaid never holds a slot” is obsolete.
- Self-declarations replaced the separate eligibility-approval UI. Iris remains responsible for dive suitability.
- Individual booking completion awards points; payment verification does not. Spent points are never restored.
- Received combines recording and verification; the separate claim queue remains for legacy records.
- Trip Messages replaced the prep-checklist/briefing product workflow; delivery is on-platform.
- Magic-link rate limits use durable token records; they are no longer an in-memory-only M7 task.
- Authentication tests insert tokens. Accepted fake email recipients can consume quota; follow AGENTS.md rather than historical recipient guidance.
- Schema pushes are not a setup step. Review schema drift and use a scoped migration plan; never accept truncation prompts.

See [STATUS](../STATUS.md) for pending integration, policy conflicts, test maintenance and release work.
