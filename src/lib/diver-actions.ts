'use server'
import { auth } from '@/auth'
import { transactionDb } from '@/db'
import { auditLog, bookings, customers, trips } from '@/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { activeUpcoming, equipmentEditable, parseEquipment } from './diver-equipment'
import { profileQualifications } from './diver-qualifications'

export async function saveDiverProfile(form: FormData): Promise<string> {
  const session = await auth()
  if (!session?.user?.customerId || !transactionDb || form.get('expectedCustomerId') !== session.user.customerId) return 'unauthenticated'
  const name = String(form.get('name') ?? '').trim()
  const phone = String(form.get('phone') ?? '').trim()
  const locale = form.get('locale')
  const agency = String(form.get('agency') ?? '').trim()
  const level = String(form.get('level') ?? '').trim()
  const dives = Number(String(form.get('dives') ?? '').trim() || NaN)
  let equipment
  try { equipment = parseEquipment(JSON.parse(String(form.get('equipment')))) } catch { return 'invalid' }
  if (name.length < 2 || name.length > 200 || phone.length > 40 || !['en','zh'].includes(String(locale)) || !agency || agency.length > 100 || !level || level.length > 100 || !Number.isInteger(dives) || dives < 0 || dives > 10000 || !equipment) return 'invalid'
  try {
    const result = await transactionDb.transaction(async tx => {
      const [old] = await tx.select().from(customers).where(and(eq(customers.id,session.user.customerId!),eq(customers.userId,session.user.id!),isNull(customers.mergedInto))).for('update')
      if (!old) return 'unauthenticated'
      const previous = old.diverProfile ?? {}
      const before = profileQualifications(previous)
      if (form.get('expectedQualifications') !== JSON.stringify(before)) return 'stale'
      const agencyOther = agency === 'Other' ? String(form.get('agency_other') ?? '').trim().slice(0,100) : ''
      const levelOther = level === 'Other' ? String(form.get('level_other') ?? '').trim().slice(0,100) : ''
      const profile = { agency,level,dives,equipment,agencyOther,levelOther }
      // A booking can be more specific than the saved profile. Sync only edited fields.
      const changes = {
        ...(before.agency !== agency || before.agencyOther !== agencyOther ? { certAgency:agency, agencyOther } : {}),
        ...(before.level !== level || before.levelOther !== levelOther ? { certLevel:level, levelOther } : {}),
        ...(before.dives !== dives ? { loggedDives:dives } : {}),
      }
      await tx.update(customers).set({ name,phone,locale:locale as 'en'|'zh',diverProfile:profile }).where(eq(customers.id,old.id))
      const affected = await tx.select({ booking:bookings,trip:trips }).from(bookings).innerJoin(trips,eq(bookings.productId,trips.id)).where(and(eq(bookings.customerId,old.id),eq(bookings.productType,'trip'))).orderBy(bookings.id).for('update', { of: bookings })
      for (const { booking,trip } of affected) {
        if (!activeUpcoming(booking.status,trip.status,trip.travelStart)) continue
        if (Object.entries(changes).some(([key, value]) => booking.declarations[key] !== value)) {
          // Owner 2026-11-22: no eligibility reset — declarations are self-declared
          // under the truthfulness disclaimer; sync the data, notify Iris (info only).
          const { certAgency, certLevel, loggedDives, agencyOther, levelOther } = booking.declarations
          const original = { certAgency, certLevel, loggedDives, agencyOther, levelOther }
          await tx.update(bookings).set({ declarations:{ ...booking.declarations,...changes } }).where(eq(bookings.id,booking.id))
          await tx.insert(auditLog).values({ id:randomUUID(),actorUserId:session.user.id,action:'diver_declarations_changed',entity:'booking',entityId:booking.id,meta:{ old:original,new:{ ...original,...changes },notifyIris:true } })
        }
        if (JSON.stringify(previous.equipment) !== JSON.stringify(equipment)) await tx.insert(auditLog).values({ id:randomUUID(),actorUserId:session.user.id,action:'diver_equipment_profile_changed',entity:'booking',entityId:booking.id,meta:{ old:previous.equipment ?? null,new:equipment,notifyIris:true,bookingSnapshotUnchanged:true } })
      }
      await tx.insert(auditLog).values({ id:randomUUID(),actorUserId:session.user.id,action:'diver_profile_saved',entity:'customer',entityId:old.id,meta:{ old:{ name:old.name,phone:old.phone,locale:old.locale,profile:previous },new:{ name,phone,locale,profile } } })
      return 'saved'
    })
    revalidatePath('/myokim'); revalidatePath('/portal'); return result
  } catch { return 'error' }
}

export async function saveBookingEquipment(bookingId:string,raw:unknown):Promise<string> {
  const session = await auth()
  if (!session?.user?.customerId || !transactionDb) return 'unauthenticated'
  const equipment = parseEquipment(raw, 'booking')
  if (!equipment) return 'invalid'
  try {
    const result = await transactionDb.transaction(async tx => {
      const [owner] = await tx.select().from(customers).where(and(eq(customers.id,session.user.customerId!),eq(customers.userId,session.user.id!),isNull(customers.mergedInto)))
      if (!owner) return 'unauthenticated'
      const [row] = await tx.select({ booking:bookings,trip:trips }).from(bookings).innerJoin(trips,eq(bookings.productId,trips.id)).where(and(eq(bookings.id,bookingId),eq(bookings.customerId,owner.id),eq(bookings.productType,'trip'))).orderBy(bookings.id).for('update', { of: bookings })
      if (!row) return 'unauthenticated'
      if (!equipmentEditable(row.booking.status,row.trip.status,row.trip.travelStart)) return 'cutoff'
      await tx.update(bookings).set({ equipment:equipment as unknown as Record<string,unknown> }).where(eq(bookings.id,bookingId))
      await tx.insert(auditLog).values({ id:randomUUID(),actorUserId:session.user.id,action:'booking_equipment_saved',entity:'booking',entityId:bookingId,meta:{ old:row.booking.equipment,new:equipment,notifyIris:true } })
      return 'saved'
    })
    revalidatePath('/myokim'); revalidatePath('/portal'); return result
  } catch { return 'error' }
}
