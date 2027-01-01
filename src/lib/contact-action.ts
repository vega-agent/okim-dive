'use server'

/**
 * M3: contact form → inquiries table (MVP-SPEC §10, §13).
 * Server-side validation at the boundary; PDPA consent recorded (§14).
 * The raw select value is kept as interest_detail so the portal queue (M5)
 * shows exactly what the diver chose; trip selections link to the trips row.
 */
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db, transactionDb } from '@/db'
import { inquiries, trips } from '@/db/schema'

import { publicTripFilter } from './public-trip-filter'
import { isStaticContactInterest } from './contact-options'
import { isTiomanSite, tiomanEnquiryInterest, tiomanEnquirySlug, tripInterestValue } from './trip-sales'

export type InquiryResult = { status: 'success' | 'error' | 'withdrawn' }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const text = (formData: FormData, key: string, max: number) => String(formData.get(key) ?? '').trim().slice(0, max)

export async function submitInquiry(formData: FormData): Promise<InquiryResult> {
  const name = text(formData, 'name', 200)
  const email = text(formData, 'email', 200)
  const message = text(formData, 'message', 5000)
  const interestRaw = formData.get('interest')
  const choices = formData.getAll('consent')
  const consent = choices.length === 1 && choices[0] === 'on'

  if (!name || !EMAIL_RE.test(email) || !message || typeof interestRaw !== 'string' || !consent) {
    return { status: 'error' }
  }

  const groupSizeRaw = text(formData, 'group_size', 10)
  const groupSize = groupSizeRaw ? Number(groupSizeRaw) : null
  if (groupSize !== null && (!Number.isInteger(groupSize) || groupSize < 1 || groupSize > 1000)) {
    return { status: 'error' }
  }

  const namedTrip = interestRaw === tiomanEnquiryInterest || (interestRaw.startsWith('trip:') && interestRaw.length > 5)
  if (!namedTrip && !isStaticContactInterest(interestRaw)) return { status: 'error' }

  const inquiry: typeof inquiries.$inferInsert = {
    id: randomUUID(),
    name,
    email,
    interest: namedTrip || interestRaw === 'trip-other' ? 'trip' : interestRaw.startsWith('course-') ? 'course' : 'other',
    interestDetail: interestRaw,
    message,
    whatsapp: text(formData, 'whatsapp', 40) || null,
    preferredDates: text(formData, 'dates', 200) || null,
    groupSize,
    certification: text(formData, 'certification', 200) || null,
    locale: formData.get('locale') === 'zh' ? 'zh' : 'en',
    consentAt: new Date(),
  }

  try {
    if (namedTrip) {
      if (!transactionDb) return { status: 'error' }
      const target = interestRaw === tiomanEnquiryInterest
        ? eq(trips.slug, tiomanEnquirySlug) : eq(trips.id, interestRaw.slice(5))
      return await transactionDb.transaction(async (tx): Promise<InquiryResult> => {
        // Keep publication and sales mode stable until the linked enquiry is saved.
        const [trip] = await tx.select({ id: trips.id, slug: trips.slug, salesMode: trips.salesMode,
          locationKey: trips.locationKey, locationEn: trips.locationEn, locationZh: trips.locationZh,
          diveSiteEn: trips.diveSiteEn, diveSiteZh: trips.diveSiteZh })
          .from(trips).where(and(publicTripFilter(), target)).for('share')
        if (!trip || tripInterestValue(trip) !== interestRaw) return { status: 'withdrawn' }
        // Tioman booking conversion uses interestDetail, while tripId identifies the selected listing.
        const interestDetail = isTiomanSite(trip) ? tiomanEnquiryInterest : interestRaw
        await tx.insert(inquiries).values({ ...inquiry, interestDetail, tripId: trip.id })
        return { status: 'success' }
      })
    }
    if (!db) return { status: 'error' }
    await db.insert(inquiries).values(inquiry)
    return { status: 'success' }
  } catch {
    console.error('[contact] Inquiry could not be saved.')
    return { status: 'error' }
  }
}
