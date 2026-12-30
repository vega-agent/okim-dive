---
name: okim-product-design
description: Plan, critique, prototype or implement Okim Dive navigation, page purpose, content hierarchy and customer or instructor journeys across mobile and desktop in English and Simplified Chinese. Use for page additions or retirement, responsive changes and UX reviews. Skip purely backend or operational work.
---

# Okim Dive product design

Treat mobile and desktop as views of one service. Start with the decision a visitor or Iris needs to make. Preserve the approved watercolor identity and the promise “Learn with care. Explore with wonder.”

## Set scope from the request

- For advice or audit, give a recommendation and its evidence. Leave code alone. For a prototype, identify which interactions are simulated. For authorized implementation, follow through to rendered verification within the approved stage.
- Check git status and read AGENTS.md and docs/STATUS.md. Preserve concurrent work. Follow the repository reading rules, including docs/design/OKIM-DIVE-VIBE.md, BRAND-GUIDE.md, DESIGN-SYSTEM.md §§13–14 and the content checklist as applicable. Use docs/design/PRD.md for route scope and docs/design/MVP-SPEC.md for booking and Portal decisions. Check actual callers and current owner decisions when a document conflicts with the build.
- Keep small fixes small. For consequential decisions, identify the audience, entry point, intended outcome, constraints, recurring work and reversibility. Name the uncertainty that could change the recommendation. Discuss one material decision at a time. Respect settled choices.

## Decide what earns space

Trace the path from arrival through the next meaningful action. Include direct links from social or messaging apps. Choose the relevant people and states.

| Person | Question to answer | Check the handoff |
|---|---|---|
| Beginner | Which course suits my experience? | Can they find requirements and enquire with context? |
| Certified diver | Does this trip suit my dates and needs? | Can they distinguish an enquiry, a bookable departure and an unavailable option? |
| Returning member or guest | What did I arrange and what remains? | Keep guest and member paths distinct. Preserve honest booking and payment status. |
| Iris | What needs my attention and what will the diver see? | Check what arrives, who must act and how mistakes are corrected. |

For each affected page or action, identify its unique purpose, source of truth, maintenance owner and fallback if stale or absent. Compare keeping, combining, relocating and removing it. Explain the cost of leaving it unchanged. A vacated navigation slot can stay empty.

For a route change, trace desktop links, mobile shortcuts and overflow, footer, contextual links, shared URLs, legacy redirects, metadata, translations, tests and maintained docs. Check which actually exist. Preserve navigation for signed-out visitors. Verify old URLs reach a useful destination without loops.

Example — trip photos already maintained on Instagram do not automatically justify a Gallery, embedded feed or additional menu link. Check existing Contact and footer access. Keep essential trip information available without a social login. Use verified trip imagery when it answers a specific question and is available for use. Separate the recommendation from any route edit.

## Review the composition before building a redesign

1. Compare the rendered baseline, current proposal and at least two related Okim pages side by side at phone and desktop widths. Read the relevant approved template, pilot and brand guidance. Record what to carry forward and where the references themselves fail. Check the actual artwork uncropped.
2. List each proposed section alongside its owning page. Remove repeated explanations and catalogues. Retain a shortcut when it saves a meaningful step. State what would be lost by cutting it.
3. Plan the painting first. Identify the focal subject, quiet space for type, reading order and transition for each crop. Inspect at thumbnail size with copy obscured. If consecutive sections look like interchangeable panels, or a wash hides the subject, recompose before adding detail.
4. Compare paired proposals on the same task when direction is contested. Critique the strongest objection to each separately from test results. Check whether a visitor can feel the place and see how to act without reading every block. Show the work at actual size. Respect the owner's visual review stage before applying it across pages.
5. Keep experiments and rejected layouts out of the approved design system. Record status and evidence separately. Passing layout checks cannot establish visual acceptance.

## Design the same task twice

Inspect the source and existing rendered behavior first. For a redesign, show paired layouts or annotated sketches before committing to a visual direction. Use real labels and plausible content lengths in both languages. Keep destination names, eligibility, prices, availability and action meaning consistent across layouts.

- **Phone** — prioritize the immediate decision, reachable controls and readable sequencing. Test landscape, short screens, sticky bars, keyboard overlap, sheets and returning to the previous selection.
- **Desktop** — use width for useful comparison, context and clear grouping. Check pointer and keyboard access, focus order and reading length. Decide what deserves a visible link versus secondary placement.
- **Both** — explain what appears first, what can wait and where the action leads. Check intermediate widths where navigation changes. Preserve working deep links, selected trip and drafts. Test relevant empty, unavailable, error and recovery states. Check text legibility against the actual crop of the painting.

For a contested choice, compare alternatives against the same task and operational effort. Recommend one. Distinguish observed behavior from inference. Scroll length, preference and competitor screenshots alone cannot establish usability or conversion.

## Verify and report

Use isolated local data and the repository's service limits. Avoid real sends, shared database changes and release actions unless separately authorized.

- For changed UI inspect English and Simplified Chinese on both a phone and desktop. Start around 390 and 1280 CSS pixels. Add 320, landscape and both sides of the actual breakpoint when relevant. Verify language changes, pinned page locale, long labels and user-entered data.
- Exercise the journey through its next screen. Check touch area, keyboard focus and dismissal, zoom/reflow, reduced motion when relevant, contrast, horizontal overflow and whether fixed UI obscures content or focus. Apply Okim's 48px mobile navigation target. Distinguish project standards from formal accessibility findings.
- Run applicable lint, typecheck, scoped tests and isolated build for implementation. Capture paired views of meaningful states. State missing fonts, simulated data, emulation, device gaps or unavailable evidence. Never report an unrun check as passed.
- Lead with the decision or highest-impact finding. Give evidence, user consequence, recommended change and how to verify it. State what remains for Jeff's visual judgment or Iris's operational confirmation. Separate local work, commit, push, Preview and Production.
