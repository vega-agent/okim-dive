# Okim Dive design workflow review

29 December 2026 · Research and recommendation · No site change or release approval

## Recommendation

Keep the current design system. Use one repository skill, [$okim-product-design](../../.agents/skills/okim-product-design/SKILL.md), to decide what belongs on the site, test journeys across screens and review the result. Start with the visitor's decision. A page can be well styled and still be the wrong thing to build.

## Evidence and gaps

- [The PRD](../design/PRD.md) already requires a clear journey or substantial content to justify a route. It also lists Gallery as live. [The current page](../../app/(site)/gallery/page.tsx) promises future photos. Jeff says media belongs to individual trips and is maintained on Instagram. The gap is applying the route rule to existing pages when their content changes.
- [The navigation](../../src/components/navbar.tsx), [footer](../../src/components/site-footer.tsx), [Contact](../../app/(site)/contact/page.tsx) and [legacy redirect](../../vercel.json) distribute responsibility for finding or retiring a destination. A mobile-only menu review misses these dependencies.
- The earlier audit measured page height and button placement under emulation. Those measurements help reproduce layouts. They cannot establish that visitors struggle, prefer a particular menu or book more often. Mobile priority comes from the owner. No device split or conversion rate was verified.
- The [design system](../design/DESIGN-SYSTEM.md) already defines typography, bilingual behavior and app interactions. Duplicating those rules in another design generator increases the chance of conflicting advice.

## Installed capabilities

Reviewed local instructions against three jobs — deciding page purpose, shaping the interaction and verifying rendered behavior.

| Installed skill | Best use here | Limit |
|---|---|---|
| project-discovery | Brief a genuinely new service | Its own scope excludes restarting agreed work |
| grilling | Stress-test a disputed decision when requested | Avoid a broad interview for a reversible layout fix |
| prototype-design | Compare hierarchy and visual treatments within approved behavior | Inspiration does not validate a customer journey |
| ui-ux-expert | Review feedback, recovery, consistency and focus | Its generic tokens, dark mode and component states need filtering against the Okim system |
| web-design-guidelines | Review implemented controls, forms and navigation | Local copy fetches live rules. Current [upstream skill](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines) uses a bundled reference. Record the version used when repeatability matters |
| vercel-react-best-practices | Investigate measured loading and rendering bottlenecks | Does not determine what information belongs on a page |

## External evaluation

This is a review of published instructions and capabilities, without installing packages or benchmarking generated designs. Selection criteria were fit with the existing brand, coverage beyond installed skills, ability to review real interactions and maintenance cost.

| Candidate | Judgment for Okim Dive |
|---|---|
| [Impeccable](https://github.com/pbakaus/impeccable) | Strongest optional addition. Its separation of UX critique, responsive adaptation and technical audit addresses the review gap. Try a scoped critique if repeated issues persist. Avoid generating parallel product and design documents. |
| [Anthropic frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) | Useful for an intentional visual concept and typography. Lower priority here because the watercolor direction and bilingual type roles are approved. |
| [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Its design system generator solves a problem Okim has already addressed. Defer unless exploring a new brand. |
| [Vercel agent skills](https://github.com/vercel-labs/agent-skills) | Retain installed coverage. A second installation adds little. |
| [Mobbin](https://mobbin.com/) | Optional reference for comparing real mobile and web patterns. A screenshot gives no evidence of booking success. |
| [Figma MCP](https://developers.figma.com/docs/figma-mcp-server/) | Useful if Iris and Jeff want to annotate alternative layouts on a shared canvas. For now use paired browser views to assess actual wrapping, sticky elements and state transitions. |

## Workflow for the next review

1. Trace a beginner arriving at Courses and a returning diver opening a shared trip link. Record how each reaches an appropriate next step, including unavailable options. Include My Okim and the Iris handoff where relevant.
2. Inventory destinations once across desktop, mobile, footer and deep links. Record the question answered, source, upkeep owner and consequence of removing each. Mark keep, merge, move or retire. Resolve consequential scope changes with Jeff.
3. Sketch the same task at phone and desktop widths. Use actual English and Chinese labels. Compare what visitors can see, choose and recover from. Keep the watercolor atmosphere where it supports comprehension.
4. Review one decision at a time with paired views and a recommended choice. Implement within approved scope. Check menu, direct entry, back navigation and the next screen as one journey.
5. Verify using the skill's checks. For human validation, ask a prospective diver to find an appropriate option and explain what happens next without prompting. Ask Iris what she would receive and maintain. Record observed confusion separately from design opinions.

### Example decision for Gallery

Recommend retiring the empty destination on both layouts without filling its slot. Retain existing Instagram access in Contact and the footer. A visitor deciding on a trip should have the essential facts in the site even if Instagram is unavailable. If removal is implemented, check inbound links and choose a useful destination for both old URLs, avoiding a redirect chain. Trips is a candidate. Confirm it reflects the old link's intent. No new feed, media upload workflow or per-trip maintenance obligation follows from this recommendation.
