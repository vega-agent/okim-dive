# Portal v2 — sibling handoff note (2026-11-22 evening, portal-v2 chat)

Portal regrouped per Jeff-approved OPC/PORTAL-REDESIGN-V2-PLAN.md (MVP-SPEC #35,
DESIGN-SYSTEM v1.18). Tabs are now **Actions / Trips / Money / Settings**
(ids `portal-tab-actions|trips|money|settings`). Flows, server actions, points
rules, emails and the trip-messages feature are UNCHANGED — messages composer
page only linked, never edited (TRIP-MESSAGES-OWNERSHIP-NOTE stands).

## Selector changes that affect sibling specs

| Spec | Line | Old | New |
|---|---|---|---|
| tests/completion-points.spec.mjs | 25 | `#portal-tab-bookings` click, then per-row `.portal-complete` form | Completion now lives in Actions → `#completions` fold (ended trips) as a **dialog**: click `Mark completed` → `dialog.portal-dialog` form with `name="participated"`. Also available per confirmed row via `Complete` button in trip manifests / All bookings. |
| tests/seamless-flow.spec.mjs | 89 | `#portal-tab-bookings` | `#portal-tab-trips`; flat list is the collapsed `#bookings` fold (click `#bookings > summary` first). Withdraw is a dialog confirm now (row `Withdraw` button → `dialog.portal-dialog` → `Withdraw booking`). |
| tests/m5-policies.spec.mjs | 23 | `#portal-tab-manage` | `#portal-tab-settings` (`#policies`/`#settings` ids unchanged inside). |
| tests/m5-trips.spec.mjs | 25 | `#portal-tab-manage` + trips table rows | `#portal-tab-trips`; trips are cards `#trip-<id>` with `.portal-trip-actions` (Edit/Duplicate/Close forms unchanged actions). `#trips` id still exists. Past trips under a collapsed fold. |
| tests/completion-critical.spec.mjs | 33–36, 61–65 | Scrapes SSR HTML for the `participated` form; redemption form inline in Money | Both forms are now **dialog-only** (not in SSR HTML). Open the dialog first (Actions → completions → Mark completed; Money → Redeem Okim Points), then scrape/operate `dialog.portal-dialog form`. `#verify` claim form still SSR-rendered (fold body renders closed). `/portal#money` hash was never a key — use `#points`/`#finance` or click the tab. |

Unchanged anchors: `#requests`, `#verify`, `#inquiries`, `#finance`, `#points`,
`#policies`, `#settings`, `#trips`, `#bookings` (now a fold in Trips). New:
`#refunds`, `#completions`, `#receipts`, `#updates`, `#trip-<id>`.
Booking anchor ids `#booking-<id>` exist ONLY in the All bookings flat list.

## Status

- portal-tabs.spec.mjs rewritten for v2 (portal-owned) — GREEN on isolated
  snapshot (port 3220, OKIM_DISABLE_EMAILS=1, token-insert, zero sends, zero
  residue) together with a mobile 390px EN/CN rendered check.
- typecheck + lint clean. Shared 3100 NOT rebuilt (sibling check owns it).
- Jeff's visual approval at 3100 pending a quiet-window rebuild; no commit
  without his go. Questions → Jeff; plan in OPC/PORTAL-REDESIGN-V2-PLAN.md.
## Pricing v2 (MVP-SPEC #42, 2026-11-22) — sibling spec impacts

- `updateTripSettings` now reads **`depositAmount` + `depositDueDays`** (repeated
  form fields, one pair per deposit row). Legacy `depositType` / `depositValue`
  form fields are IGNORED; the server always writes deposit_type='fixed' and
  deposit_value = first deposit (kept in sync for interim wizard/Received).
  Specs POSTing percent deposits must switch to amount/due pairs, e.g.
  `depositAmount: '30', depositDueDays: '60'` (was depositType:'percent',
  depositValue:'30'). Affected: tests/m5-trips-lifecycle.spec.mjs (4 sites),
  tests/m6-integration.spec.mjs (1 site).
- Per-trip `rmRate` form field is no longer read — the rate is global (portal
  Settings default_rm_rate), snapshotted at createTrip and frozen. Specs
  asserting per-trip rate edits (completion-critical, completion-points,
  m5-financial, m5-trips-lifecycle, m6-integration) should assert the frozen
  snapshot instead; ledger rate snapshots are unchanged.
- New table `trip_deposits` (trip_id, sort, amount, due_days). Publish gate:
  each amount > 0, sum(deposits) ≤ price. Duplicate copies deposit rows.
  Fixture cleanup must delete trip_deposits rows for PT-/fixture trips.
- Settings UI: no percent pills, no depositValue/rmRate inputs; deposit rows
  use `.deposit-row` with the same square ×/+ `.list-editor-btn` pattern.
- Diver multi-deposit booking flow is a SEPARATE design pass
  (OPC/MULTI-DEPOSIT-FLOW-HANDOFF.md); interim wizard/Received use deposit #1.
- Root-cause fix in src/db/index.ts: neon driver forces fetch `cache:'no-store'`
  (Next.js production fetch cache was serving stale DB reads). If a sibling
  sees stale trip data, rebuild clean — do not add workaround revalidations.

## Settings lifecycle consolidation (MVP-SPEC #43, 2026-11-22)

- Launch / Cancel trip / Delete draft cards merged into ONE Launch card.
  Cancel reason + consent now live in a PortalDialog, not an inline card.
  Specs scraping the old inline cancel form (`input[name=reason]` on the page,
  `cancel-help` CardHelp, standalone Delete card) must open the dialog first:
  click `.trip-lifecycle-row button` "Cancel trip…" / "Delete draft…".
- Close trip / Back to draft are now dialog confirms too (were direct buttons
  in `.portal-eligibility`); that form now holds only open/inquiries.
- Settings + content editor pages now import styles/portal-tabs.css — all
  `.btn` there render the clean v2 language (no watercolor/cream). Messages
  page NOT touched (sibling-owned); its buttons keep the old look until its
  owner imports the same sheet.

## Nav icon actions + field blockers (MVP-SPEC #44, 2026-11-22)

- Launch card REMOVED from Settings. Launch/save actions are now 44px square
  icon buttons in the sticky TripEditorNav (right-aligned `.trip-editor-actions-nav`):
  save / open / inquiries / close / back-to-draft / delete. Specs clicking
  `.portal-eligibility button[name=state]` or the old Launch card must target
  `.trip-editor-nav .icon-action` (forms still POST setLaunchState with
  name=state value=open|inquiries|closed|draft).
- Publish blockers render on fields (`.field-blocked`, amber + data-tip),
  not as a `.portal-warning` list in Settings. Blocker type gained optional
  `fields: string[]` (additive; server gate unchanged).
- Cancel trip moved to the Trips list: `.portal-trip-card .icon-action-danger`
  opens the reason+consent dialog (same cancelTrip action). A CLOSED
  `dialog.portal-dialog` (Cancel) is now always in the Trips tab DOM —
  scope dialog locators to `dialog.portal-dialog[open]` (portal-tabs and
  mobile specs already updated).
- Content page save moved to the nav (`form="trip-content-form"`); the
  bottom row keeps only the demo-fill button. ListEditor gained optional
  `flagTip` prop (additive).

## Editor nav bugfix trio (MVP-SPEC #45, DESIGN-SYSTEM v1.29, 2026-11-23)

- `.icon-action-primary` is DELETED (IconAction prop + CSS). Save icons on
  Settings AND Content are white/border like all action icons; dark fill is
  reserved for the active tab. Specs must not reference `.icon-action-primary`
  or assert a Deep Sea save — assert `rgb(255, 255, 255)` instead.
- Disabled launch tooltips now keep the action name + reason:
  "Open for booking — Complete the highlighted fields first" (CN:
  "开放预订 — 请先完成标记的字段"); same pattern for Inquiries only.
  Specs matching only /highlighted|标记/ still pass; name is now present too.
- Sticky moved from the nav to the WHOLE head:
  `.trip-editor-head:has(.trip-editor-nav)` = sticky card (top 88px, 72px
  below 640px, z-index 50, white bg/border/radius/padding); the inner
  `.trip-editor-nav` is now `position: static` with no card chrome. Specs
  asserting `.trip-editor-nav` position sticky must switch to
  `.trip-editor-head` (lifecycle-check.spec.mjs already rewritten: scroll
  800px → head top ≈88px below the fixed navbar, save still visible).
  Applies to Settings/Content/Messages (shared TripEditorNav); the policy
  editor head is unaffected (no trip-editor nav inside).
- Snapshot runs need `PLAYWRIGHT_BASE_URL=http://localhost:3220` — the repo
  portal-tabs spec defaults callbackUrl to 3100 and will hang otherwise.
- 3100 rebuilt 2026-11-23 evening (quiet window) with
  `AUTH_URL=http://localhost:3100 OKIM_DISABLE_EMAILS=1` (emails + hold sweep
  suppressed). Jeff: hard-refresh (Cmd+Shift+R).

## Confirmed trips only in the editor (MVP-SPEC #46, DESIGN-SYSTEM v1.30, 2026-11-23)

- "Inquiries only" is removed from Iris's trip editor: no chat icon, launch
  form, or `state=inquiries` transition. `setLaunchState` now accepts only
  `draft|open|closed`; Open always writes `status=open`.
- Tioman (TRP-001) KEEPS its existing public `on_request` state and simple
  `/contact` CTA. Its portal badge is now "On request" / "按需安排", not
  "Inquiries only". No DB migration; public On request rendering is unchanged.
- General Contact Us inquiries and the full-trip Register-interest waitlist are
  separate features and explicitly unchanged.
- `tests/portal-tabs.spec.mjs` gains a second, token-cleaning regression test:
  no inquiries control in the editor, Tioman EN/CN badge, public contact CTA,
  no booking CTA. Snapshot suite is now 7 specs, all green on 3220 with zero
  residue/sends. `PLAYWRIGHT_BASE_URL=http://localhost:3220` remains required.
- 3100 rebuilt 2026-11-23 with emails/hold sweep suppressed; the new focused
  regression also passed there. Jeff: hard-refresh (Cmd+Shift+R).

## Content list rows: Translate moves into the row (MVP-SPEC #47, DESIGN-SYSTEM v1.31, 2026-11-23)

- `ListEditor` prop `trailing` (a ReactNode rendered in the section head) is
  REPLACED by `translate={{ from, to, textFor(i) }}`. The icon renders as the
  4th cell of every row: `[input][×][+][Translate]`. Specs that clicked
  `.list-editor-head .translate-icon-btn` must click
  `.list-editor-row .translate-icon-btn` (one per row).
- Translate is per row: it fills that row from the same index of the other
  language. There is no whole-list replace-all control any more, and the
  content editor no longer keeps a `fills` list-override state.
- Layout: `.list-editor-row` is `minmax(0,1fr) 44px 44px 44px` only when a
  translate button renders (`:has(.translate-icon-btn)`); without Chrome's
  Translator API it stays 3 tracks. ≤480px the field is full width and the
  ×/+ /Translate cluster wraps right-aligned beneath it.
- Verified 1280 / 390 / 320 px (no overflow) + per-row translate interaction;
  portal-tabs specs green on the rebuilt 3100. `tests/m5-trips.spec.mjs`
  (`#portal-tab-manage`) and `tests/m5-trips-lifecycle.spec.mjs`
  (`/portal/trips/new`) still fail on PRE-EXISTING v2/new-trip-removal drift —
  not caused by #47.

## Blocker dot moves beside the label text (MVP-SPEC #48, DESIGN-SYSTEM v1.32, 2026-11-23)

- `.field-blocked::before` (absolute 8px dot in the field's top-right corner and
  its `.list-editor` variant) is REMOVED. The dot is now a real span,
  `<span class="blocker-dot" aria-hidden="true">`, rendered at the end of the
  field's label text ("Summary ●", "Departure ●"). Specs must not look for a
  corner dot; target `.blocker-dot` (one per blocked field) and expect it inside
  the label line.
- Why a span: `.booking-form label` / `.translate-field` labels are grid
  containers, so a `::after` dot lays out as a separate item under the text.
  Labels that are themselves grid containers now wrap their text in a span.
- Unchanged: amber input outline (`.field-blocked` border rules), field tooltip
  (`::after` with `data-tip`), 8px dot. Verified EN desktop 1280 + 390: dot
  7.2px after the last glyph, same line, no overlap/overflow, tooltip opacity 1.

## Demo fill retired (MVP-SPEC #49, DESIGN-SYSTEM v1.33, 2026-11-23)

- The Content editor no longer has "Fill with example (demo)". Gone: the DEMO
  fixture copy, `demo` state, `<input name="demoFill">`, the bottom
  `.trip-editor-actions` row on that page, and the help bullet. The `.trip-editor-actions`
  CSS class remains — trip-messages.tsx still uses it.
- `updateTripContent` no longer sets `sample = true`; the audit meta is now just
  `{ locale }`. `trip.sample` stays data-only (seeded sample trips keep their
  Sample badges). Specs must not POST `demoFill`.
- Form remount key is now `${lang}-${trip.updatedAt}` (no `demo` term).
