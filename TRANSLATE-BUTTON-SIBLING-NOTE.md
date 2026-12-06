# Translate button — sibling note (2026-11-22 evening, portal-v2 chat)

Jeff directed a Chrome built-in Translator API draft-assist button across
Messages / Trips / Payment instructions (MVP-SPEC #36, DESIGN-SYSTEM v1.19,
decision trail OPC/BILINGUAL-TRANSLATE-PLAN.md). It amends #32's "no embedded
AI" for this on-device assist only; publish gates and server actions UNCHANGED.

## Edits in sibling-owned files (additive, no flow changes)

- `src/components/trip-messages.tsx` (trip-messages chat): useRef on the four
  subject/body fields; one `<TranslateButton>` per language block (fills the
  other language's subject+body); help li 1 mentions the button. Composer
  validation, publish/edit/delete actions, outbox untouched.
- `src/components/trip-content-editor.tsx` (trips chat): formRef + fills state;
  one `<TranslateButton>` in the language card translating the SAVED other
  language into the current one (6 text fields via form elements, 4 ListEditors
  via key-remount with translated items — `list-editor.tsx` itself untouched);
  fine-print note "save edits there first". Derived display lines, difficulty
  pills, demo-fill, save action untouched.

## New shared files (this chat owns)

`src/lib/browser-translate.ts`, `src/components/translate-button.tsx`,
`styles/translate.css` (imported by the button component — works on pages that
don't import portal-tabs.css). Button renders NOTHING when the API/pair is
unsupported (Safari/Firefox/mobile keep the manual flow).

## Spec impact

- trip-messages specs: composer DOM gains refs + a `.translate-wrap` span per
  language block (hidden in headless — no Translator API). Existing selectors
  unchanged; EN zero-CJK scans unaffected (button hidden).
- m5-trips / content specs: language card gains `.content-translate-row`
  (hidden in headless). ListEditor keys now include a fills nonce (0 normally).
- If a spec stubs `window.Translator`, the button appears — avoid stubbing it
  globally unless testing the assist.

Verified: tsc/lint clean; snapshot checks green (graceful hiding + stubbed
fills); zero sends/residue. Questions → Jeff.
## Follow-up (same evening): list row controls (DESIGN-SYSTEM v1.20)

- `src/components/list-editor.tsx`: row inputs kept; each row now has two 44px
  square buttons at the right — × removes the row, + inserts a row below.
  Bottom Add button removed. NEW `styles/list-editor.css` (bundled).
- `src/lib/trip-actions.ts` UNCHANGED (repeated-input parsing as before).
- m5-trips specs: `.list-editor-add` is gone; use the row `+` button
  (`.list-editor-btn`, aria-label "Add … n") to add rows; per-row inputs and
  `.list-editor-remove`-style removal now via the row `×` (`.list-editor-btn`).

## Follow-up 2: display lines single-source (MVP-SPEC #37, DESIGN-SYSTEM v1.21)

- `src/lib/trip-actions.ts`: updateTripSettings + updateTripContent now ALWAYS
  write all 14 display columns from deriveDisplay(facts). Override parsing
  (useOverride_/…Override) removed. `trip-content-editor.tsx` DerivedField is
  read-only preview (no checkbox/input).
- DB: all 7 trips' display columns regenerated from facts (backup:
  qwenwork temp display-columns-backup.json). TRP-001 date/duration lines now
  empty until facts set in Settings (fixed-trip rule).
- m5-trips specs asserting override persistence must drop those cases;
  specs asserting stored display text should expect derived wording.

## Follow-up 3: location-driven facts, slug/timezone inputs removed (MVP-SPEC #38, DESIGN-SYSTEM v1.22)

- NEW `src/lib/locations.ts` (curated Tioman/Sipadan/Raja Ampat/Other: names,
  currency, airport, timezone). NEW column `trips.location_key` (additive SQL,
  default 'tioman'); all 8 trips backfilled (backup: qwenwork temp
  location-backfill-backup.json). Sipadan currency corrected USD→MYR; Raja
  Ampat timezone → Asia/Jayapura; display lines regenerated.
- `trip-actions.ts`: updateTripSettings reads locationKey (currency/timezone/
  location names auto from LOCATIONS; Other = manual); slug no longer parsed
  from form — auto-regenerated from titleEn while draft; updateTripContent no
  longer writes locationEn/Zh.
- `trip-settings-editor.tsx`: Destination select + read-only airport/currency/
  timezone hint; slug input → read-only URL; timezone input removed; currency
  select disabled for curated locations. `trip-content-editor.tsx`: location
  input removed. `trip-detail.tsx` + `trips/[slug]/page.tsx`: airportEn/Zh
  props + Nearest airport fact.
- m5-trips specs: drop assertions on input[name=slug], input[name=
  departureTimezone], content location field; settings saves must send
  locationKey (or rely on default 'other' handling — send locationKey to keep
  curated facts). Public trip page facts now include an airport row.

## Follow-up 4: merged new-trip, country+dive site, dual currency, grouped facts (MVP-SPEC #39, DESIGN-SYSTEM v1.23)

- DELETED: app/(site)/portal/trips/new/page.tsx, src/components/trip-new-form.tsx
  (recoverable in Trash). New trip = form action createTrip in portal-trips.tsx
  (instant draft 'Untitled trip' → Settings). createTrip no longer requires a
  name form field.
- locations.ts is now COUNTRIES (Asia: malaysia/indonesia/thailand/philippines/
  japan/maldives/sri-lanka/vietnam) with localCurrency+timezone; exports
  COUNTRIES/COUNTRY_KEYS/countryOf (old LOCATIONS exports gone).
- NEW columns: dive_site_en/zh, airport_en/zh; location_key values now country
  keys (default 'malaysia'); 9 trips backfilled (backup: qwenwork temp
  country-backfill-backup.json).
- trip-actions: updateTripSettings owns titleEn/Zh + diveSite/airport + composed
  locationEn/Zh + country; currency = payment select (MYR/SGD/USD); content
  save no longer writes title. Settings editor has name inputs + Translate.
- trip-detail: facts now .trip-facts-groups (4 .trip-facts-group cards);
  old .trip-facts strip gone; deposit/balance moved into Cost group.
- m5-trips specs: /portal/trips/new route gone (create via portal button or
  createTrip action); title assertions move to Settings; facts selectors change.

## Follow-up 5: per-field translate icons + Sample checkbox removed (MVP-SPEC #40, DESIGN-SYSTEM v1.24)

- TranslateButton now renders a 44px icon (.translate-icon-btn, data-tip
  tooltip) + status line, NOT a text button; parents wrap fields in
  .translate-field grid. NEW icon public/assets/icons/ui-translate.webp.
- Per-field wiring: trip-settings-editor (names), trip-messages (subject/body
  per language), portal-settings (instructions), trip-content-editor (summary/
  notes/requirements/inquiryLabel + ListEditor `trailing` prop for the 4 lists).
  Bulk .content-translate-row removed. ListEditor gained optional `trailing`.
- Settings sample checkbox removed; updateTripSettings preserves trip.sample.
- Specs: .translate-wrap/.btn selectors gone → .translate-icon-btn
  (aria-label = tooltip text); one click fills ONE field (lists via head icon).

## Follow-up 6: Location = dive site + country; auto airport/jetty (MVP-SPEC #41, DESIGN-SYSTEM v1.25)

- locations.ts gains SITES (11 curated Asian sites, match[] keywords) +
  matchSite(name). Typed airport inputs REMOVED from trip-settings-editor;
  airport/jetty now auto-written server-side in updateTripSettings from
  matchSite(diveSite). NEW columns jetty_en/zh; 10 trips synced.
- Settings shows .location-facts read-only grid (currency, tz+offset, airport,
  jetty); dive site EN input is controlled state (live match display).
- trip-detail Where group + trips/[slug] page: jettyEn/Zh props + row.
- m5-trips specs: airport input assertions must go; expect auto values from
  SITES for known dive sites; .location-facts replaces the old hint line.
