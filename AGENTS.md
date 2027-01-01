# Okim Dive — Agent Working Rules

These rules apply to every agent working in this repository, regardless of model or provider.

## Required reading by task

- **Starting or resuming repository work:** read `docs/STATUS.md` for current implementation, unresolved decisions and ownership pointers.

- **Any code, page, content, UX, or image work:** read `docs/design/OKIM-DIVE-VIBE.md`.
- **Copy or content work:** also read `docs/design/CONTENT-REVIEW-CHECKLIST.md`.
- **Visual, layout, typography, image, or bilingual/i18n work:** read `docs/design/BRAND-GUIDE.md` and `docs/design/DESIGN-SYSTEM.md` (including §13 app surfaces and §14 locale handling) BEFORE editing, and audit the rendered result against them. Redesigns extend the approved visual language; they never introduce a new one.
- **Bilingual hard rule (DESIGN-SYSTEM §14):** one language at a time — never hardcode "English / 中文" literals; locale-dependent UI lives in client components; EN surfaces contain zero CJK except the language switcher; user-entered data displays as submitted.
- **Project scope or route changes:** also read `docs/design/PRD.md`.

Do not read every reference file by default. Read only what the task requires.

## Core rule

> **Learn with care. Explore with wonder.**

New work must feel like Okim Dive: warm, nature-loving, safety-conscious, quietly adventurous, and visually thoughtful.

## Content guardrail

Every new sentence, section, image, or decoration must earn its space by helping visitors understand, decide, prepare, or feel more confident. Do not add filler, repeat a clear heading, or carry over unapproved Okim Explorer content.

Use verified current Okim Dive facts only. Ask before publishing uncertain claims about safety, health, certification, pricing, availability, payment, booking, facilities, or conservation.

## Delivery guardrail

Inspect existing source and rendered output before editing. For content changes, check English and Simplified Chinese and run the content checklist. For visual changes, inspect desktop and mobile rendering. Run the repository's validation commands before handoff.

Never publish credentials, bank details, passwords, API keys, tokens, or connection strings.

## External-service discipline (databases, email, all APIs) — owner rule 2026-11-22

**General rule, every project — not just this one.** Hosted databases (Neon, Supabase, any provider), email senders (Brevo, etc.), and third-party APIs all run on plans with rate limits, quotas, and storage caps — usually free tiers. Treat every external call as a budgeted resource. Testing must be done properly and as required, never by blasting massive test traffic at a live service.

- **Test surgically.** Make only the requests a test needs to prove its claim. No mass fixture floods, no retry storms, no polling loops, no brute-force re-runs against live services. One well-designed assertion beats ten blind attempts.
- **Default to zero live side effects in tests:** stub or skip external sends where possible; use synthetic addresses with outbound mail blocked; insert auth tokens directly instead of requesting real sign-in emails; delete every fixture you create — storage caps are real.
- **Know the plan's limits before any heavy run** (daily quota, rate limit, storage). Check usage/send logs before and after. When a limit is hit, stop and report — never retry-loop through it.
- **Minimize DB traffic:** batch reads instead of per-row loops, no speculative writes, no unnecessary schema pushes or migrations.
- **Real side effects** (live emails, paid API calls, production writes) **only when explicitly required and owner-approved.**

**Okim mail decision, 1 January 2027.** Brevo is dedicated to Okim Dive. Resend is reserved for other projects. Keep keys separate. Never use a legacy Okim credential in a different project. The [Brevo Free allowance](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) is 300 sends per day and excess transactional mail can queue. Confirm the actual account and available credits before approved live testing.

Okim tests use token-insert sign-in and zero real sends. Mock the provider or verify local suppression. Never rely on the recipient domain to prevent delivery. The old two-desktop-canary approval applied to the previous provider only. Real sends require separate approval. Run the full suite only in a quiet window with Jeff's go-ahead, one runner at a time.

Neon free ≈ 0.5 GB, no FK cascades. Purge fixtures in dependency order inside one transaction. Never accept `db:push` truncate prompts.

See `CLAUDE.md` for the concise implementation and handoff checklist. `CLAUDE.md` is retained as a compatibility filename; these rules apply equally to Vega, Claude, Codex, and other agents.
