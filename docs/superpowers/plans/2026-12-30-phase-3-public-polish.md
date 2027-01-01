# Phase 3 — Public pages and diver checkout

**30 December 2026.** Phase 3.1 reduced illustration downloads. Phase 3.2 improved contrast and keyboard access. Phase 3.3 added public link previews. All three changes are local and uncommitted. The original artwork, layouts and navigation destinations are unchanged.

This work follows the [site roadmap](../../design/PRD.md#phase-3-polish) and the [accepted checkout](2026-12-30-diver-checkout.md).

## Why start with images?

On desktop, a diver opening the booking form downloaded six PNGs for Courses and About. None appeared on the form. On the 390px Courses page, three illustrations displayed at 117 × 117 CSS pixels but used 5,892,733 bytes. The largest source was 1,254 pixels wide.

| Local page | Width | Before | Before with background routes blocked | After with normal navigation |
| --- | ---: | ---: | ---: | ---: |
| Home | 390px | 6.61 MiB | 0.99 MiB | 0.99 MiB |
| Courses | 390px | 6.40 MiB | 6.39 MiB | 0.80 MiB |
| Trips | 1280px | 8.17 MiB | 0.78 MiB | 0.79 MiB |
| Guest checkout | 1280px | 8.05 MiB | 0.66 MiB | 0.66 MiB |
| Guest checkout | 390px | 0.66 MiB | 0.66 MiB | 0.66 MiB |

Blocking background requests was a diagnostic comparison. It saved almost nothing on Courses itself. Turning off prefetch everywhere would leave that problem in place and could delay the next page.

## Progress

### 1. Reduce illustration downloads

- [x] Chromium attributed the original requests to link preloads. Mobile Home and Courses downloaded three course PNGs each. Desktop Trips and checkout downloaded all six. Mobile checkout requested none.
- [x] [Courses](../../../app/(site)/courses/page.tsx) and [About](../../../app/(site)/about/page.tsx) now use Next Image. The [image settings](../../../next.config.js) add widths of 117, 234 and 351 pixels for 1×, 2× and 3× screens. Exact sizes and quality 95 preserved more detail in the artwork than the first trial at 128, 256 and 384 pixels. Home keeps its 74px cards and default quality. Its higher-density thumbnail source went from 256 to 234 pixels.
- [x] None of the five normal loads requested any of the six original PNGs after the change. At 1× the three Courses images totalled 23,584 bytes and the three About images totalled 25,088 bytes. Trips and checkout requested no versions of these illustrations, so link prefetch stays enabled.
- [x] The [regression test](../../../tests/smoke.spec.mjs) failed on the old build and passed on the new one. It checks original requests, decoded pixels and displayed size. All 22 targeted Chromium cases passed across runs. Four console checks required access to the public font hosts. Lint, TypeScript and the production build passed.
- [x] English and Simplified Chinese comparisons at 390 and 1280px showed matching card dimensions and positions. The small shifts during the desktop Chinese language change were identical before and after. Delaying the images left the cards stable in 12 checks across Chromium, WebKit and Firefox on mobile Chinese and desktop English layouts.

### 2. Improve contrast and check keyboard access

The [brand guide](../../design/BRAND-GUIDE.md) sets a minimum contrast of 4.5:1 for normal text. The table uses foreground colours and sampled background pixels from the desktop Trips page. The header is translucent, so the measured ratio varies with the artwork beneath it.

| Text and state | Before | After |
| --- | ---: | ---: |
| Language switch on hover | 2.62:1 | 6.59:1 |
| Selected desktop link at the top | 3.66:1 | 6.53:1 |
| Selected desktop link after scrolling | 3.86:1 | 6.88:1 |
| Trip badge and primary action | 4.17:1 | 4.91:1 |
| Footer link on hover or keyboard focus | 2.77:1 | 7.56:1 |

- [x] Reuse the darker coral for actions with white labels, including Send Enquiry and Create booking. Desktop links use the mobile navigation ink and retain the coral underline. The active desktop link also exposes the current page to assistive technology. The language switch and footer links use Ocean Mist for interaction feedback.
- [x] Restore outlines for enquiry and checkout fields, including the date picker and consent checkboxes. Reserve the header height once when scrolling. Make room for the whole enquiry message field above the mobile bar. The [public regression tests](../../../tests/public-accessibility.spec.mjs) cover contrast and both directions of focus movement.
- [x] Check Home, Courses, Contact, Trips, the sample departure and checkout at 320, 390, 844 landscape, 968, 969 and 1280px in English and Simplified Chinese. All 144 forward and backward Chromium passes kept focus visible between the fixed bars with reduced motion. Mobile navigation targets measured at least 48px. At 200% Chromium zoom, all six pages fit a 640 × 422 CSS pixel viewport in both languages.
- [x] Follow Home → Courses → enquiry and Trips → scheduled departure → checkout at all six widths in both languages. The course selection and trip title carried through. Closing either policy step restored focus without granting consent. A queued close event could dismiss an immediately reopened review. The [dialog](../../../src/components/booking-policy.tsx) now resets its state at dismissal, with a [regression check](../../../tests/tioman/booking-feedback.spec.ts) for rapid reopening.

WebKit and Firefox spot checks covered the enquiry name and message, guest email and both ways to open and dismiss the policy dialog at 390, 844 landscape and 1280px. WebKit needed extra space above the caret. Firefox needed space for the five-line message before focus entered it.

The local public-page run passed 24 checks. The desktop project skipped two mobile-only tests that passed in the mobile project. All 18 isolated enquiry, guest and member booking scenarios passed with email disabled. All 45 local rehearsal tables matched their initial counts and fingerprints after cleanup. Lint, TypeScript and the production build passed.

The axe colour check reported no definite violations in 48 states. It left some text unassessed in 46 states, including text over artwork. The table above covers the changed colours directly. Physical-phone and screen-reader checks for Phase 3.2 remain open.

### 3. Make public links useful when shared

Before Phase 3.3, the eight sampled routes returned no Open Graph tags or canonical links. The local example departure had a title and no description. The five public landing pages already had descriptions.

- [x] Give Home, About, Courses, Trips and Contact canonical URLs without query parameters, Open Graph tags and Twitter cards. Generate one 1200 × 630 JPEG for each page from its existing watercolour at build time. The five local images measured 103.5 to 138.2 KiB each.
- [x] Use the published title and summary for a departure, with a preparation prompt when its summary is blank. Use the Trips image. Edits appear on the next request. Unpublished and historical demo trips return 404. Trips marked as samples have a generic title, noindex and no social card.
- [x] Keep checkout, account, invitation, roster, instructor and document pages outside the new metadata. Preserve their existing indexing and access rules. Keep the browser tab in the visitor’s chosen language on first load, navigation and language changes. Crawlers receive English because the language preference is stored in the browser.
- [ ] Before publication, confirm the public HTTPS origin and image choices with Jeff. Set `OKIM_PUBLIC_ORIGIN` for build and runtime only on the intended site. Leave protected deployments unset. Test actual sharing and caching after a separately approved release.

The [metadata checks](../../../tests/tioman/public-metadata.spec.mjs) read response HTML before JavaScript ran, using WhatsApp, Facebook and Twitter crawler user agents. The [catalogue checks](../../../tests/tioman/public-catalogue.spec.mjs) now distinguish their own bilingual test trip from the existing published Lantern Reef. All nine isolated tests passed with email disabled. The counts and fingerprints of all 45 local rehearsal tables matched their initial state after cleanup.

At 390 and 1280px, all six pages had the expected English and Simplified Chinese tab titles and no horizontal overflow. The local public-page run passed 24 checks. The two mobile-only checks passed on mobile and skipped desktop. Lint, TypeScript and the production build passed. In a separate local build with `OKIM_PUBLIC_ORIGIN` unset, all six pages returned preview text without canonical links, social URLs or image URLs. Local HTML checks cannot establish how a live messaging service will display a card.

## Evidence and limits

For Phase 3.1, both production builds ran locally on port 3100 with demo trips and email disabled. The baseline used the public pages at local commit `16bf32d`. The comparison changed the Courses and About image markup and the shared image settings. Contact draft recovery and Tioman rehearsal work remain separate.

For each cell, open a fresh Chromium context at the listed width, 844px height and 1× density. Allow only local GET requests. Use reduced motion, wait for network idle before scrolling, then sum the navigation and local resource `encodedBodySize` values excluding `_rsc` requests. Only for the blocked column, return an empty 204 for background route requests marked by `_rsc` or `next-router-prefetch`. Each cell is one local observation. External fonts were blocked. Real phone load times remain unmeasured for Phase 3.1.

The English and Simplified Chinese baseline covered Home, About, Courses, Trips, a trip detail, checkout, Contact and signed-out My Okim at 390 and 1280px, plus the open refund dialog. No horizontal overflow appeared in those 36 states. axe-core 4.13.0 supplied the contrast findings. Chromium, WebKit and Firefox restored focus when the policy dialog was dismissed in the sampled layouts. WebKit's default Tab sequence differed, so those checks do not establish full keyboard or screen reader coverage.

**Boundary.** Preserve the accepted design, booking rules, prices, equipment switches, notes and separate acknowledgements. Hosted database changes, policy publication, real email, commits, pushes and deployments require separate approval. No release action belongs to this plan.
