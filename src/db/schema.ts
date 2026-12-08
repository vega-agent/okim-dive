/**
 * Okim Dive — Drizzle schema (MVP-SPEC §12, one record book).
 * Append-only ledger; human-readable diver-facing IDs (CUS-xxx, BKG-xxx).
 */
import { type AnyPgColumn, pgTable, text, timestamp, integer, bigserial, numeric, boolean, json, jsonb, date, check, foreignKey, primaryKey, uniqueIndex, index } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { TiomanDocumentFacts } from '../lib/tioman-document-format'

/* ---------- Auth.js tables (Drizzle adapter shape) ---------- */

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name'),
  email: text('email').notNull(),
  firstEmailVerifiedAt: timestamp('first_email_verified_at', { withTimezone: true }),
  emailVerified: timestamp('emailVerified', { mode: 'date' }),
  role: text('role', { enum: ['instructor', 'customer'] }).notNull().default('customer'),
  image: text('image'),
}, (t) => [index('tioman_verified_email').on(sql`lower(btrim(${t.email}))`)])

export const accounts = pgTable('accounts', {
  id: text('id').primaryKey(),
  userId: text('userId').notNull().references(() => users.id),
  type: text('type').notNull(),
  provider: text('provider').notNull(),
  providerAccountId: text('providerAccountId').notNull(),
  refresh_token: text('refresh_token'),
  access_token: text('access_token'),
  expires_at: integer('expires_at'),
  token_type: text('token_type'),
  scope: text('scope'),
  id_token: text('id_token'),
  session_state: text('session_state'),
}, (t) => [
  uniqueIndex('account_provider_account_id').on(t.provider, t.providerAccountId),
])

export const sessions = pgTable('sessions', {
  sessionToken: text('sessionToken').primaryKey(),
  userId: text('userId').notNull().references(() => users.id),
  expires: timestamp('expires', { mode: 'date' }).notNull(),
})

export const verificationTokens = pgTable('verification_tokens', {
  identifier: text('identifier').notNull(),
  token: text('token').notNull(),
  expires: timestamp('expires', { mode: 'date' }).notNull(),
}, (t) => [index('verification_token_identifier').on(t.identifier)])

/* ---------- Customers ---------- */

// Name captured at the email step for new divers (owner decision 2026-11-21):
// stashed by email until the magic link verifies, then applied at diver creation.
export const signupNames = pgTable('signup_names', {
  email: text('email').primaryKey(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
})

export const customers = pgTable('customers', {
  diverProfile: json('diver_profile').$type<Record<string, unknown>>(),
  id: text('id').primaryKey(), // CUS-001
  userId: text('user_id').references(() => users.id),
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone'),
  locale: text('locale', { enum: ['en', 'zh'] }).notNull().default('en'),
  mergedInto: text('merged_into'), // instructor-only merge; null = live record
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('customer_email_unique').on(t.email),
  index('tioman_customer_email').on(sql`lower(btrim(${t.email}))`),
  // Unique diver names so Iris never sees ambiguous customers (owner 2026-11-21).
  // Partial: '' = setup pending, many pending customers may coexist.
  uniqueIndex('customer_name_unique').on(sql`lower(${t.name})`).where(sql`${t.name} <> ''`),
])

/* ---------- Trips (Iris-set rules; bilingual content) ---------- */

export const trips = pgTable('trips', {
  departureTimezone: text('departure_timezone').notNull().default('Asia/Kuala_Lumpur'),
  locationKey: text('location_key').notNull().default('malaysia'),
  diveSiteEn: text('dive_site_en'),
  diveSiteZh: text('dive_site_zh'),
  airportEn: text('airport_en'),
  airportZh: text('airport_zh'),
  jettyEn: text('jetty_en'),
  jettyZh: text('jetty_zh'),
  salesMode: text('sales_mode', {enum:['scheduled','on_demand','historical_demo']}).notNull().default('scheduled'),
  id: text('id').primaryKey(), // TRP-001
  slug: text('slug').notNull().unique(),
  status: text('status', { enum: ['draft', 'open', 'on_request', 'full', 'departed', 'completed', 'cancelled'] }).notNull().default('draft'),
  currency: text('currency', { enum: ['MYR', 'SGD', 'USD'] }).notNull().default('MYR'),
  priceAmount: numeric('price_amount', { precision: 10, scale: 2 }).notNull(),
  depositType: text('deposit_type', { enum: ['fixed', 'percent'] }).notNull().default('percent'),
  depositValue: numeric('deposit_value', { precision: 10, scale: 2 }).notNull(),
  balanceDueDate: date('balance_due_date'),
  balanceDueDays: integer('balance_due_days').notNull().default(30),
  capacity: integer('capacity').notNull().default(1),
  minParticipants: integer('min_participants').notNull().default(1),
  rmRate: numeric('rm_rate', { precision: 10, scale: 4 }).notNull().default('1'),
  // Requirements (Iris-set; instructor decides, AI never does — MVP-SPEC §9)
  reqCertLevel: text('req_cert_level'),
  reqMinDives: integer('req_min_dives'),
  reqInsurance: boolean('req_insurance').notNull().default(false),
  reqMedical: boolean('req_medical').notNull().default(true),
  travelStart: timestamp('travel_start', { mode: 'date' }),
  travelEnd: timestamp('travel_end', { mode: 'date' }),
  // Bilingual content
  titleEn: text('title_en').notNull(),
  titleZh: text('title_zh').notNull(),
  locationEn: text('location_en'),
  locationZh: text('location_zh'),
  summaryEn: text('summary_en'),
  summaryZh: text('summary_zh'),
  // Display fields (M3): free-text card/dialog values from data/trips/*.json.
  // Structured columns above drive booking logic (M4+); these drive rendering.
  sortOrder: integer('sort_order').notNull().default(0),
  travelDatesEn: text('travel_dates_en'),
  travelDatesZh: text('travel_dates_zh'),
  durationEn: text('duration_en'),
  durationZh: text('duration_zh'),
  difficultyEn: text('difficulty_en'),
  difficultyZh: text('difficulty_zh'),
  groupSizeEn: text('group_size_en'),
  groupSizeZh: text('group_size_zh'),
  costDisplayEn: text('cost_display_en'),
  costDisplayZh: text('cost_display_zh'),
  costBasisEn: text('cost_basis_en'),
  costBasisZh: text('cost_basis_zh'),
  depositTextEn: text('deposit_text_en'),
  depositTextZh: text('deposit_text_zh'),
  balanceTextEn: text('balance_text_en'),
  balanceTextZh: text('balance_text_zh'),
  cancellationTextEn: text('cancellation_text_en'),
  cancellationTextZh: text('cancellation_text_zh'),
  requirementsTextEn: text('requirements_text_en'),
  requirementsTextZh: text('requirements_text_zh'),
  inquiryLabelEn: text('inquiry_label_en'),
  inquiryLabelZh: text('inquiry_label_zh'),
  highlightsEn: json('highlights_en').$type<string[]>(),
  highlightsZh: json('highlights_zh').$type<string[]>(),
  itineraryEn: json('itinerary_en').$type<string[]>(),
  itineraryZh: json('itinerary_zh').$type<string[]>(),
  includedEn: json('included_en').$type<string[]>(),
  includedZh: json('included_zh').$type<string[]>(),
  additionalCostsEn: json('additional_costs_en').$type<string[]>(),
  additionalCostsZh: json('additional_costs_zh').$type<string[]>(),
  notesEn: text('notes_en'),
  notesZh: text('notes_zh'),
  published: boolean('published').notNull().default(false),
  sample: boolean('sample').notNull().default(false), // honest sample label — vibe doc rule
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
}, t => [check('trips_sales_mode', sql`${t.salesMode} IN ('scheduled','on_demand','historical_demo')`)])

/* ---------- Bookings (product-agnostic for Phase 2 course booking) ---------- */

export const bookings = pgTable('bookings', {
  originalPriceAmount: numeric('original_price_amount', { precision: 10, scale: 2 }),
  departureTimezone: text('departure_timezone'),
  paymentRevision: integer('payment_revision').notNull().default(0),
  cancellationKind: text('cancellation_kind', { enum: ['diver_withdrawal', 'nonpayment', 'no_show', 'operator_cancelled', 'postponement_declined'] }),
  refundEntitlementAmount: numeric('refund_entitlement_amount', { precision: 10, scale: 2 }),
  refundBaselineAmount: numeric('refund_baseline_amount', { precision: 10, scale: 2 }),
  requestOperationKey: text('request_operation_key'),
  acknowledgmentAttemptedAt: timestamp('acknowledgment_attempted_at', { withTimezone: true, mode: 'date' }),
  equipment: json('equipment').$type<Record<string, unknown>>(),
  id: text('id').primaryKey(), // BKG-001
  guestEmail: text('guest_email'),
  customerId: text('customer_id').references(() => customers.id),
  productType: text('product_type', { enum: ['trip', 'course'] }).notNull().default('trip'),
  productId: text('product_id').notNull(),
  status: text('status', {
    enum: ['awaiting_deposit', 'payment_claimed', 'deposit_verified', 'confirmed', 'completed', 'refund_flagged', 'cancelled', 'eligibility_declined', 'expired'],
  }).notNull().default('awaiting_deposit'),
  eligibilityStatus: text('eligibility_status', { enum: ['pending', 'approved', 'declined'] }).notNull().default('pending'),
  policyVersionId: text('policy_version_id').references(() => policyVersions.id),
  acceptedAt: timestamp('accepted_at', { mode: 'date' }),
  depositAmount: numeric('deposit_amount', { precision: 10, scale: 2 }),
  balanceAmount: numeric('balance_amount', { precision: 10, scale: 2 }),
  currency: text('currency', { enum: ['MYR', 'SGD', 'USD'] }).notNull(),
  pointsDiscountAmount: numeric('points_discount_amount', { precision: 10, scale: 2 }),
  // Declarations (JSON): cert, dives, insurance, medical, emergency contact, age
  declarations: json('declarations').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { mode: 'date' }),
  cancelledAt: timestamp('cancelled_at', { mode: 'date' }),
  cancelReason: text('cancel_reason'),
  // 14-day deposit soft-hold (decision #22, seamless flow S1–S2): reserves one
  // slot from creation; reminder 3 days before expiry; sweep releases unpaid.
  holdExpiresAt: timestamp('hold_expires_at', { mode: 'date' }),
  reminderSentAt: timestamp('reminder_sent_at', { mode: 'date' }),
}, (t) => [
  check('bookings_diver_identity', sql`${t.customerId} IS NOT NULL OR ${t.guestEmail} IS NOT NULL`),
  index('bookings_guest_email').on(t.guestEmail).where(sql`${t.guestEmail} IS NOT NULL`),
  uniqueIndex('bookings_request_operation_key').on(t.requestOperationKey),
  check('bookings_schedule_required', sql`${t.originalPriceAmount} IS NOT NULL AND ${t.originalPriceAmount} > 0 AND ${t.originalPriceAmount} < 'Infinity'::numeric AND ${t.departureTimezone} IS NOT NULL AND length(trim(${t.departureTimezone})) > 0`),
  check('bookings_payment_revision_nonnegative', sql`${t.paymentRevision} >= 0`),
  check('bookings_cancellation_kind', sql`${t.cancellationKind} IN ('diver_withdrawal','nonpayment','no_show','operator_cancelled','postponement_declined')`),
  check('bookings_refund_amounts', sql`(${t.cancellationKind} IS NULL AND ${t.refundEntitlementAmount} IS NULL AND ${t.refundBaselineAmount} IS NULL) OR (${t.cancellationKind} IS NOT NULL AND ${t.refundEntitlementAmount} IS NOT NULL AND ${t.refundEntitlementAmount} >= 0 AND ${t.refundEntitlementAmount} < 'Infinity'::numeric AND ${t.refundBaselineAmount} IS NOT NULL AND ${t.refundBaselineAmount} >= 0 AND ${t.refundBaselineAmount} < 'Infinity'::numeric)`),
])

export const overseasGuestClaims = pgTable('overseas_guest_claims', {
  bookingId: text('booking_id').primaryKey().references(() => bookings.id),
  deadline: timestamp('deadline', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  points: integer('points').notNull(),
  rmAmount: numeric('rm_amount').notNull(),
  ruleSnapshot: json('rule_snapshot').$type<Record<string, unknown>>().notNull(),
})

export const overseasGuestMail = pgTable('overseas_guest_mail', {
  id: text('id').primaryKey(),
  bookingId: text('booking_id').notNull().references(() => bookings.id),
  kind: text('kind', { enum: ['receipt', 'invoice', 'invitation'] }).notNull(),
  recipient: text('recipient'),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull().default('pending'),
  attempt: integer('attempt').notNull().default(0),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
})

export const bookingStages = pgTable('booking_stages', {
  id: text('id').primaryKey(),
  bookingId: text('booking_id').notNull().references(() => bookings.id),
  position: integer('position').notNull(),
  kind: text('kind', { enum: ['deposit', 'final'] }).notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  dueDate: date('due_date'),
}, (t) => [
  uniqueIndex('booking_stages_booking_position').on(t.bookingId, t.position),
  check('booking_stages_kind_position', sql`${t.amount} < 'Infinity'::numeric AND ((${t.kind}='deposit' AND ${t.position} IN (1,2) AND ${t.amount}>0) OR (${t.kind}='final' AND ${t.position}=3 AND ${t.amount}>=0))`),
  check('booking_stages_positive_due', sql`${t.amount}=0 OR ${t.dueDate} IS NOT NULL`),
])

/* ---------- Payment claims + payments ---------- */

export const paymentClaims = pgTable('payment_claims', {
  kind: text('kind', { enum: ['deposit', 'balance', 'full'] }).notNull().default('deposit'),
  recordedBy: text('recorded_by'),
  operationKey: text('operation_key').unique(),
  id: text('id').primaryKey(),
  bookingId: text('booking_id').notNull().references(() => bookings.id),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  currency: text('currency', { enum: ['MYR', 'SGD', 'USD'] }).notNull(),
  paidOn: timestamp('paid_on', { mode: 'date' }).notNull(),
  reference: text('reference').notNull(), // Booking ID as transfer reference
  screenshotKey: text('screenshot_key'), // nullable: v1 evidence stays in WhatsApp (decision #20); instructor-recorded claims
  submittedAt: timestamp('submitted_at', { mode: 'date' }).notNull().defaultNow(),
  status: text('status', { enum: ['pending', 'verified', 'rejected'] }).notNull().default('pending'),
})

export const payments = pgTable('payments', {
  receiptSnapshot: json('receipt_snapshot').$type<Record<string, unknown>>(),
  sourcePaymentId: text('source_payment_id'),
  operationKey: text('operation_key').unique(),
  id: text('id').primaryKey(),
  bookingId: text('booking_id').notNull().references(() => bookings.id),
  claimId: text('claim_id').references(() => paymentClaims.id),
  kind: text('kind', { enum: ['deposit', 'balance', 'full', 'refund'] }).notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  currency: text('currency', { enum: ['MYR', 'SGD', 'USD'] }).notNull(),
  rmRate: numeric('rm_rate', { precision: 10, scale: 4 }),
  rmAmount: numeric('rm_amount', { precision: 12, scale: 2 }),
  verifiedBy: text('verified_by'), // audit: who
  verifiedAt: timestamp('verified_at', { mode: 'date' }), // audit: when
  receiptNo: text('receipt_no').unique(),
}, (t) => [uniqueIndex('payment_claim_once').on(t.claimId)])

export const paymentAllocations = pgTable('payment_allocations', {
  paymentId: text('payment_id').notNull().references(() => payments.id),
  stageId: text('stage_id').notNull().references(() => bookingStages.id),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
}, (t) => [
  primaryKey({ name: 'payment_allocations_pkey', columns: [t.paymentId, t.stageId] }),
  check('payment_allocations_positive', sql`${t.amount} > 0 AND ${t.amount} < 'Infinity'::numeric`),
])

export const invoices = pgTable('invoices', {
  id: text('id').primaryKey(),
  bookingId: text('booking_id').notNull().references(() => bookings.id),
  number: text('number').notNull().unique(),
  issuedAt: timestamp('issued_at', { mode: 'date' }).notNull().defaultNow(),
  pointsRedemptionId: text('points_redemption_id'),
})

/* ---------- Okim Points: append-only ledger, never a balance ---------- */

export const pointsLedger = pgTable('points_ledger', {
  tiomanEntitlementId: text('tioman_entitlement_id').unique().references((): AnyPgColumn => tiomanEntitlements.id),
  sourceLotId: text('source_lot_id'),
  operationKey: text('operation_key').unique(),
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull().references(() => customers.id),
  bookingId: text('booking_id').references(() => bookings.id),
  paymentId: text('payment_id').references(() => payments.id),
  type: text('type', { enum: ['earned', 'manual', 'redeemed', 'expired', 'reversed', 'restored'] }).notNull(),
  points: integer('points').notNull(),
  rmAmount: numeric('rm_amount', { precision: 12, scale: 2 }),
  rateSnapshot: numeric('rate_snapshot', { precision: 10, scale: 4 }),
  ruleSnapshot: json('rule_snapshot').$type<Record<string, unknown>>(),
  expiresAt: timestamp('expires_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
  note: text('note'),
}, (t) => [
  index('points_ledger_customer').on(t.customerId),
  check('tioman_lot_origin', sql`${t.tiomanEntitlementId} IS NULL OR
    (${t.type} = 'earned' AND ${t.bookingId} IS NULL AND ${t.sourceLotId} IS NULL AND ${t.points} > 0)`),
])

/* ---------- Versioned policies ---------- */

export const policyVersions = pgTable('policy_versions', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['refund', 'privacy', 'terms'] }).notNull(),
  version: integer('version').notNull(),
  bodyEn: text('body_en').notNull(),
  bodyZh: text('body_zh').notNull(),
  effectiveAt: timestamp('effective_at', { mode: 'date' }).notNull().defaultNow(),
  createdBy: text('created_by'),
}, (t) => [uniqueIndex('policy_kind_version').on(t.kind, t.version)])

/* ---------- Settings, inquiries, checklist, briefings, audit ---------- */

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: json('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
})

export const inquiries = pgTable('inquiries', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  interest: text('interest', { enum: ['course', 'trip', 'other'] }).notNull().default('other'),
  interestDetail: text('interest_detail'), // raw form selection, e.g. course-open-water
  tripId: text('trip_id').references(() => trips.id),
  message: text('message').notNull(),
  // Contact-form extras (M3): structured for the portal inquiry queue (M5)
  whatsapp: text('whatsapp'),
  preferredDates: text('preferred_dates'),
  groupSize: integer('group_size'),
  certification: text('certification'),
  locale: text('locale', { enum: ['en', 'zh'] }).notNull().default('en'),
  consentAt: timestamp('consent_at', { mode: 'date' }), // PDPA consent at inquiry (§14)
  status: text('status', { enum: ['new', 'handled'] }).notNull().default('new'),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
})

export const tripDeposits = pgTable('trip_deposits', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  sort: integer('sort').notNull().default(0),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  dueDate: date('due_date'),
  dueDays: integer('due_days').notNull(), // days before departure
}, (t) => [
  index('trip_deposits_trip').on(t.tripId),
  uniqueIndex('trip_deposits_trip_sort').on(t.tripId, t.sort),
  check('trip_deposits_sort_range', sql`${t.sort} IN (0,1)`),
])

export const tripChecklistItems = pgTable('trip_checklist_items', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  labelEn: text('label_en').notNull(),
  labelZh: text('label_zh').notNull(),
  done: boolean('done').notNull().default(false),
  sort: integer('sort').notNull().default(0),
})

export const briefings = pgTable('briefings', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  draftText: text('draft_text'), // QwenWork manual-handoff draft (§15)
  approvedText: text('approved_text'),
  approvedBy: text('approved_by'), // Iris — human approval, AI never decides safety
  approvedAt: timestamp('approved_at', { mode: 'date' }),
  source: text('source').notNull().default('qwenwork-handoff'),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
})

/* ---------- Trip messages (Luma-style stream, TRIP-MESSAGES-SPEC 2026-11-22) ----------
   On-platform delivery only for now (channel='platform'); email is a post-production
   option. Publish = human approval; edits/deletes audited with before-text.
   Audience filtered at VIEW time: late bookers see earlier matching messages. */

export const tripMessages = pgTable('trip_messages', {
  id: text('id').primaryKey(), // MSG-001
  tripId: text('trip_id').notNull().references(() => trips.id),
  label: text('label').notNull(), // free tag for sorting: Briefing, Checklist, Weather…
  subjectEn: text('subject_en').notNull(),
  subjectZh: text('subject_zh').notNull(),
  bodyEn: text('body_en').notNull(),
  bodyZh: text('body_zh').notNull(),
  audience: text('audience', { enum: ['confirmed', 'all_active'] }).notNull().default('confirmed'),
  channel: text('channel').notNull().default('platform'),
  publishedBy: text('published_by'),
  publishedAt: timestamp('published_at', { mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { mode: 'date' }),
}, (t) => [index('trip_messages_trip').on(t.tripId)])

export const messageReads = pgTable('message_reads', {
  messageId: text('message_id').notNull().references(() => tripMessages.id),
  customerId: text('customer_id').notNull().references(() => customers.id),
  seenAt: timestamp('seen_at', { mode: 'date' }).notNull().defaultNow(),
}, (t) => [uniqueIndex('message_read_unique').on(t.messageId, t.customerId)])

export const auditLog = pgTable('audit_log', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull(),
  at: timestamp('at', { mode: 'date' }).notNull().defaultNow(),
  meta: json('meta').$type<Record<string, unknown>>(),
}, (t) => [index('audit_entity').on(t.entity, t.entityId)])

/* ---------- Tioman on-demand classes, parties and individual quotes ---------- */

export const tiomanKinds = ['open_water', 'advanced_open_water', 'refresher', 'fun_dive', 'other_course'] as const
export const tiomanChannels = ['website', 'whatsapp', 'walk_in', 'returning', 'other'] as const
export type TiomanKind = typeof tiomanKinds[number]
export type TiomanChannel = typeof tiomanChannels[number]
export type CourseTiersMinor = Record<'1' | '2' | '3' | '4', number>

export const tiomanInstructors = pgTable('tioman_instructors', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  isIris: boolean('is_iris').notNull().default(false),
}, t => [
  uniqueIndex('tioman_single_iris').on(t.isIris).where(sql`${t.isIris}`),
  check('tioman_instructor_name', sql`btrim(${t.name}) <> ''`),
])

export const tiomanActivities = pgTable('tioman_activities', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: tiomanKinds }).notNull(),
  instructorId: text('instructor_id').notNull().references(() => tiomanInstructors.id),
  shop: text('shop').notNull(),
  startDay: date('start_day').notNull(),
  endDay: date('end_day').notNull(),
  instructorConfirmedBy: text('instructor_confirmed_by').references(() => users.id),
  instructorConfirmedAt: timestamp('instructor_confirmed_at', {withTimezone:true}),
  shopConfirmedBy: text('shop_confirmed_by').references(() => users.id),
  shopConfirmedAt: timestamp('shop_confirmed_at', {withTimezone:true}),
  privateGroup: boolean('private_group').notNull().default(true),
  capacity: integer('capacity').notNull(),
  courseTiersMinor: json('course_tiers_minor').$type<CourseTiersMinor>(),
  version: integer('version').notNull().default(1),
}, t => [
  index('tioman_activity_calendar').on(t.instructorId,t.startDay,t.endDay),
  check('tioman_activity_kind', sql`${t.kind} IN ('open_water','advanced_open_water','refresher','fun_dive','other_course')`),
  check('tioman_activity_tiers', sql`${t.courseTiersMinor} IS NULL OR (
      jsonb_typeof(${t.courseTiersMinor}::jsonb) = 'object'
      AND ${t.courseTiersMinor}::jsonb ?& ARRAY['1','2','3','4']
      AND ${t.courseTiersMinor}::jsonb - ARRAY['1','2','3','4'] = '{}'::jsonb
      AND NOT jsonb_path_exists(${t.courseTiersMinor}::jsonb, '$.* ? (@.type() != "number" || @ < 1 || @ > 2147483647 || @ != @.floor())'))`),
  check('tioman_activity_dates', sql`${t.endDay} >= ${t.startDay}`),
  check('tioman_activity_details', sql`btrim(${t.shop}) <> '' AND ${t.capacity} > 0 AND ${t.version} > 0`),
  check('tioman_activity_confirmations', sql`(${t.shopConfirmedBy} IS NULL) = (${t.shopConfirmedAt} IS NULL) AND (${t.instructorConfirmedBy} IS NULL) = (${t.instructorConfirmedAt} IS NULL)`),
])

export const tiomanRosters = pgTable('tioman_rosters', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull().references(() => tiomanActivities.id),
  linkId: text('link_id').unique(),
}, t => [uniqueIndex('tioman_roster_activity').on(t.id, t.activityId)])

export const tiomanParties = pgTable('tioman_parties', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull().references(() => tiomanActivities.id),
  rosterId: text('roster_id'),
  sourceInquiryId: text('source_inquiry_id').unique().references(() => inquiries.id),
  organiserName: text('organiser_name').notNull(),
  organiserEmail: text('organiser_email'),
  organiserPhone: text('organiser_phone'),
  intakeChannel: text('intake_channel', { enum: tiomanChannels }).notNull(),
  holdStatus: text('hold_status', { enum: ['quoted','held','released'] }).notNull().default('quoted'),
  shopHoldGranted: boolean('shop_hold_granted').notNull().default(false),
  holdDeadline: date('hold_deadline'),
  version: integer('version').notNull().default(1),
}, t => [
  uniqueIndex('tioman_party_activity').on(t.id,t.activityId),
  foreignKey({ name:'tioman_party_roster', columns:[t.rosterId,t.activityId], foreignColumns:[tiomanRosters.id,tiomanRosters.activityId] }),
  index('tioman_parties_by_roster').on(t.rosterId),
  index('tioman_party_by_activity').on(t.activityId),
  check('tioman_party_intake', sql`${t.intakeChannel} IN ('website','whatsapp','walk_in','returning','other')`),
  check('tioman_party_contact', sql`btrim(${t.organiserName}) <> '' AND coalesce(nullif(btrim(${t.organiserEmail}),''),nullif(btrim(${t.organiserPhone}),'')) IS NOT NULL`),
  check('tioman_party_hold', sql`${t.holdStatus} IN ('quoted','held','released') AND (${t.holdStatus} <> 'held' OR (${t.shopHoldGranted} AND ${t.holdDeadline} IS NOT NULL))`),
  check('tioman_party_version', sql`${t.version} > 0`),
])

export const tiomanRosterPlaces = pgTable('tioman_roster_places', {
  id: text('id').primaryKey(),
  partyId: text('party_id').notNull().references(() => tiomanParties.id),
  allocationOrder: bigserial('allocation_order', {mode:'bigint'}).notNull().unique(),
  name: text('name'),
  email: text('email'),
  priceMinor: integer('price_minor').notNull(),
  depositMinor: integer('deposit_minor').notNull(),
}, t => [
  index('tioman_roster_places_by_party').on(t.partyId),
  check('tioman_roster_place_quote', sql`${t.priceMinor} > 0 AND ${t.depositMinor} BETWEEN 0 AND ${t.priceMinor}`),
])

export const tiomanParticipants = pgTable('tioman_participants', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull(),
  partyId: text('party_id').notNull(),
  name: text('name').notNull(),
  email: text('email'),
  attendanceState: text('attendance_state',{enum:['pending','needs_return','no_show','completed']}).notNull().default('pending'),
  completedAt: timestamp('completed_at',{withTimezone:true}),
  completedBy: text('completed_by').references(()=>users.id),
  deliveryState: text('delivery_state',{enum:['active','withdrawn','supplier_cancelled','reschedule_required','partial_delivered']}).notNull().default('active'),
  revisedValueMinor: integer('revised_value_minor'),
  initialDepositMinor: integer('initial_deposit_minor'),
  placeSecuredAt: timestamp('place_secured_at',{withTimezone:true}),
  depositQualifiedAt: timestamp('deposit_qualified_at',{withTimezone:true}),
  settledOnce: boolean('settled_once').notNull().default(false),
  quoteCurrency: text('quote_currency', {enum:['MYR']}).notNull().default('MYR'),
  priceMinor: integer('price_minor').notNull(),
  depositMinor: integer('deposit_minor').notNull(),
}, t => [
  foreignKey({ name:'tioman_participant_party', columns:[t.partyId,t.activityId], foreignColumns:[tiomanParties.id,tiomanParties.activityId] }),
  uniqueIndex('tioman_participant_activity').on(t.id,t.activityId),
  index('tioman_participant_by_party').on(t.partyId),
  index('tioman_participant_email').on(t.activityId, sql`lower(btrim(${t.email}))`),
  check('tioman_participant_quote', sql`btrim(${t.name}) <> '' AND ${t.quoteCurrency}='MYR' AND ${t.priceMinor}>0 AND ${t.depositMinor} BETWEEN 0 AND ${t.priceMinor}`),
])

export const tiomanMutations = pgTable('tioman_mutations', {
  key: text('key').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  partyId: text('party_id').notNull(),
  activityId: text('activity_id').notNull(),
  version: integer('version').notNull(),
}, t => [
  foreignKey({ name:'tioman_mutation_party', columns:[t.partyId,t.activityId], foreignColumns:[tiomanParties.id,tiomanParties.activityId] }),
  check('tioman_mutation_input', sql`btrim(${t.key}) <> '' AND btrim(${t.fingerprint}) <> '' AND ${t.version} > 0`),
])

export const tiomanTransfers = pgTable('tioman_transfers', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull().references(() => tiomanActivities.id),
  mutationKey: text('mutation_key').notNull().unique(),
  fingerprint: text('fingerprint').notNull(),
  actorId: text('actor_id').notNull().references(() => users.id),
  payerName: text('payer_name').notNull(),
  payerEmail: text('payer_email'),
  payerPhone: text('payer_phone'),
  payerUserId: text('payer_user_id').references(() => users.id),
  bankDate: date('bank_date').notNull(),
  reference: text('reference').notNull(),
  totalMinor: integer('total_minor').notNull(),
  version: integer('version').notNull(),
  createdAt: timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
}, t => [
  index('tioman_transfer_document_owner').on(t.payerUserId),
  uniqueIndex('tioman_transfer_activity').on(t.id,t.activityId),
  check('tioman_transfer_positive',sql`${t.totalMinor} > 0 AND ${t.version} > 0`),
  check('tioman_transfer_identity',sql`btrim(${t.payerName}) <> '' AND btrim(${t.reference}) <> '' AND coalesce(nullif(btrim(${t.payerEmail}),''),nullif(btrim(${t.payerPhone}),'')) IS NOT NULL`),
])

export const tiomanAllocations = pgTable('tioman_allocations', {
  id: text('id').primaryKey(),
  transferId: text('transfer_id').notNull(),
  participantId: text('participant_id').notNull(),
  activityId: text('activity_id').notNull(),
  amountMinor: integer('amount_minor').notNull(),
}, t => [
  foreignKey({columns:[t.transferId,t.activityId],foreignColumns:[tiomanTransfers.id,tiomanTransfers.activityId]}),
  foreignKey({columns:[t.participantId,t.activityId],foreignColumns:[tiomanParticipants.id,tiomanParticipants.activityId]}),
  uniqueIndex('tioman_transfer_participant').on(t.transferId,t.participantId),
  index('tioman_allocations_participant').on(t.participantId),
  check('tioman_allocation_positive',sql`${t.amountMinor} > 0`),
])

export const tiomanReceipts = pgTable('tioman_receipts', {
  id: text('id').primaryKey(),
  transferId: text('transfer_id').notNull().unique().references(() => tiomanTransfers.id),
  snapshot: jsonb('snapshot').notNull(),
})

export const tiomanPriceChanges = pgTable('tioman_price_changes', {
  id:text('id').primaryKey(),
  participantId:text('participant_id').notNull().references(()=>tiomanParticipants.id),
  oldFeeMinor:integer('old_fee_minor').notNull(),
  oldDepositMinor:integer('old_deposit_minor').notNull(),
  newDepositMinor:integer('new_deposit_minor').notNull(),
  newFeeMinor:integer('new_fee_minor').notNull(),
  reason:text('reason').notNull(),
  actorId:text('actor_id').notNull().references(()=>users.id),
  createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
}, t=>[check('tioman_price_change_valid',sql`${t.oldFeeMinor} >= 0 AND ${t.newFeeMinor} >= 0 AND btrim(${t.reason}) <> ''`)])

export const tiomanRefunds = pgTable('tioman_refunds', {
  documentSnapshot: jsonb('document_snapshot').$type<TiomanDocumentFacts>(),
  documentUserId: text('document_user_id').references(() => users.id),
  id:text('id').primaryKey(),
  mutationKey:text('mutation_key').notNull().unique(),
  fingerprint:text('fingerprint').notNull(),
  version:integer('version').notNull(),
  allocationId:text('allocation_id').notNull().references(()=>tiomanAllocations.id),
  amountMinor:integer('amount_minor').notNull(),
  bankDate:date('bank_date').notNull(),
  reason:text('reason').notNull(),
  actorId:text('actor_id').notNull().references(()=>users.id),
  createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
}, t=>[
  index('tioman_refund_document_owner').on(t.documentUserId),
  index('tioman_refunds_allocation').on(t.allocationId),
  check('tioman_refund_valid',sql`${t.amountMinor} > 0 AND ${t.version} > 0 AND btrim(${t.reason}) <> ''`),
])


export const tiomanDecisions = pgTable('tioman_decisions', {
  id:text('id').primaryKey(),
  participantId:text('participant_id').notNull().references(()=>tiomanParticipants.id),
  actorId:text('actor_id').notNull().references(()=>users.id),
  mutationKey:text('mutation_key').notNull().unique(),
  fingerprint:text('fingerprint').notNull(),
  version:integer('version').notNull(),
  snapshot:jsonb('snapshot').notNull(),
  createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
})


export const tiomanOutcomes = pgTable('tioman_outcomes', {
  documentSnapshot: jsonb('document_snapshot').$type<TiomanDocumentFacts>(),
  documentUserId: text('document_user_id').references(() => users.id),
  id:text('id').primaryKey(),
  activityId:text('activity_id').notNull(),
  participantId:text('participant_id').notNull(),
  actorId:text('actor_id').notNull().references(()=>users.id),
  mutationKey:text('mutation_key').notNull().unique(),
  fingerprint:text('fingerprint').notNull(),
  outcome:text('outcome',{enum:['complete','no_show','needs_return','schedule_visit']}).notNull(),
  version:integer('version').notNull(),
  attendanceConfirmed:boolean('attendance_confirmed').notNull(),
  reportConfirmed:boolean('report_confirmed').notNull(),
  visitDelivered:boolean('visit_delivered').notNull(),
  recordedAt:timestamp('recorded_at',{withTimezone:true}).notNull(),
}, t=>[
  check('tioman_invoice_on_completion', sql`${t.documentSnapshot} IS NULL OR ${t.outcome} = 'complete'`),
  index('tioman_invoice_document_owner').on(t.documentUserId),
  foreignKey({columns:[t.participantId,t.activityId],foreignColumns:[tiomanParticipants.id,tiomanParticipants.activityId]}),
  uniqueIndex('tioman_first_completion').on(t.participantId).where(sql`${t.outcome}='complete'`),
])

export const tiomanDocumentMail = pgTable('tioman_document_mail', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull().references(() => tiomanActivities.id),
  recipient: text('recipient'),
  sender: text('sender'),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  status: text('status', {enum: ['pending','sending','suppressed','accepted','failed','uncertain','review']}).notNull().default('pending'),
  firstAttemptAt: timestamp('first_attempt_at', {withTimezone:true}),
  attemptedAt: timestamp('attempted_at', {withTimezone:true}),
}, t => [
  index('tioman_mail_activity').on(t.activityId),
  check('tioman_document_mail_status', sql`${t.status} IN ('pending','sending','suppressed','accepted','failed','uncertain','review')`),
])

export const tiomanVisits = pgTable('tioman_visits', {
  id: text('id').primaryKey(),
  activityId: text('activity_id').notNull(),
  participantId: text('participant_id').notNull(),
  instructorId: text('instructor_id').notNull().references(() => tiomanInstructors.id),
  shop: text('shop').notNull(),
  startDay: date('start_day').notNull(),
  endDay: date('end_day').notNull(),
  chargeMinor: integer('charge_minor').notNull(),
  scheduledBy: text('scheduled_by').notNull().references(() => users.id),
  scheduledAt: timestamp('scheduled_at',{withTimezone:true}).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at',{withTimezone:true}),
  cancelledAt: timestamp('cancelled_at',{withTimezone:true}),
}, t => [
  foreignKey({columns:[t.participantId,t.activityId],foreignColumns:[tiomanParticipants.id,tiomanParticipants.activityId]}),
  check('tioman_visit_facts',sql`btrim(${t.shop}) <> '' AND ${t.endDay} >= ${t.startDay} AND ${t.chargeMinor} >= 0
    AND (${t.deliveredAt} IS NULL OR ${t.cancelledAt} IS NULL)`),
  index('tioman_visit_calendar').on(t.instructorId,t.startDay,t.endDay),
  uniqueIndex('tioman_one_pending_visit').on(t.participantId).where(sql`${t.deliveredAt} IS NULL AND ${t.cancelledAt} IS NULL`),
  index('tioman_visit_participant').on(t.participantId),
])


export const tiomanEntitlements = pgTable('tioman_entitlements', {
  id: text('id').primaryKey(),
  participantId: text('participant_id').notNull().unique().references(() => tiomanParticipants.id),
  completedAt: timestamp('completed_at', {withTimezone:true}).notNull(),
  normalizedEmail: text('normalized_email'),
  claimDeadline: timestamp('claim_deadline', {withTimezone:true}),
  ruleSnapshot: jsonb('rule_snapshot').$type<import('../lib/tioman-reward-rule').TiomanRule>(),
  claimInvitation: jsonb('claim_invitation').$type<import('../lib/tioman-claim-mail').TiomanClaimInvitation>(),
  basis: jsonb('basis').$type<import('../lib/tioman-reward-rule').AwardSource[]>().notNull(),
  awardPoints: integer('award_points').notNull(),
  expiresAt: timestamp('expires_at', {withTimezone:true}),
  issuedCustomerId: text('issued_customer_id').references(() => customers.id),
  issuedLedgerId: text('issued_ledger_id').unique().references((): AnyPgColumn => pointsLedger.id),
}, t => [
  index('tioman_pending_claim_email').on(t.normalizedEmail).where(sql`${t.issuedCustomerId} IS NULL AND ${t.claimDeadline} IS NOT NULL`),
  index('tioman_issued_customer').on(t.issuedCustomerId).where(sql`${t.issuedCustomerId} IS NOT NULL`),
  check('tioman_entitlements_award_points_check', sql`${t.awardPoints} >= 0`),
  check('tioman_entitlements_check', sql`(${t.issuedCustomerId} IS NULL) = (${t.issuedLedgerId} IS NULL)`),
  check('tioman_entitlements_check1', sql`(${t.claimDeadline} IS NULL) = (${t.ruleSnapshot} IS NULL)
    AND (${t.expiresAt} IS NULL) = (${t.ruleSnapshot} IS NULL)
    AND (${t.ruleSnapshot} IS NOT NULL OR (${t.awardPoints} = 0 AND ${t.issuedCustomerId} IS NULL))`),
  check('tioman_entitlements_normalized_email_check', sql`${t.normalizedEmail} IS NULL OR
    (${t.normalizedEmail} <> '' AND ${t.normalizedEmail} = lower(btrim(${t.normalizedEmail})))`),
])

// A null target identifies a shareable invitation.
export const registrationInvitations = pgTable('registration_invitations', {
  id: text('id').primaryKey(),
  creator: text('creator').notNull().references(() => users.id),
  operationKey: text('operation_key').notNull(),
  targetEmail: text('target_email'),
  cap: integer('cap').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`now() + interval '168 hours'`),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  predecessor: text('predecessor').unique().references((): AnyPgColumn => registrationInvitations.id),
}, t => [
  uniqueIndex('registration_creator_operation').on(t.creator,t.operationKey),
  check('registration_cap',sql`${t.cap}>0 AND (${t.targetEmail} IS NULL OR ${t.cap}=1)`),
  check('registration_target',sql`${t.targetEmail} IS NULL OR (${t.targetEmail}=lower(btrim(${t.targetEmail})) AND ${t.targetEmail}<>'')`),
  check('registration_lifetime',sql`${t.expiresAt} - ${t.createdAt} = interval '168 hours'`),
])
export const registrationChallenges = pgTable('registration_challenges', {
  digest: text('digest').primaryKey(),
  invitationId: text('invitation_id').notNull().references(() => registrationInvitations.id),
  email: text('email').notNull(),
  preferredName: text('preferred_name').notNull(),
  locale: text('locale').notNull(),
  destination: text('destination').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  handoffDigest: text('handoff_digest').unique(),
}, t => [index('registration_challenge_expiry').on(t.expiresAt),check('registration_locale',sql`${t.locale} IN ('en','zh')`)])
export const registrationJoins = pgTable('registration_joins', {
  invitationId: text('invitation_id').notNull().references(() => registrationInvitations.id),
  userId: text('user_id').primaryKey().references(() => users.id),
  customerId: text('customer_id').notNull().unique().references(() => customers.id),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [index('registration_joins_by_invitation').on(t.invitationId)])
