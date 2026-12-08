import { randomUUID } from 'node:crypto'
import type { CourseTiersMinor, TiomanKind } from '@/db/schema'
import { localCalendarDate, parseMoneyMinor } from './payment-schedule'
import { validDay } from './tioman-bookings'
import { courseTierDefaults } from './tioman-options'
import type { TiomanResult } from './tioman-booking-actions'

export class Rejected extends Error {
  constructor(readonly result: TiomanResult) {
    super(result.status)
  }
}
export function invalid(field: string): never {
  throw new Rejected({ status: 'invalid', field })
}
export function value(form: FormData, key: string) {
  return String(form.get(key) ?? '').trim()
}
export function checked(form: FormData, key: string) {
  return form.get(key) === 'on'
}
export function text(input: unknown, max: number, field: string) {
  if (typeof input !== 'string' || input.trim().length > max) invalid(field)
  return input.trim()
}
export function email(input: unknown, field: string) {
  const result = text(input ?? '', 254, field)
  if (result && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) invalid(field)
  return result || null
}
function money(input: unknown, field: string) {
  try {
    const minor = parseMoneyMinor(String(input))
    if (minor <= 2147483647) return minor
  } catch {}
  return invalid(field)
}
function json(form: FormData, key: string): unknown {
  try {
    return JSON.parse(value(form, key))
  } catch {
    return invalid(key)
  }
}
export function tiers(form: FormData, kind: TiomanKind): CourseTiersMinor | null {
  if (!courseTierDefaults[kind]) return null
  const rates = json(form, 'tiers')
  if (!Array.isArray(rates) || rates.length !== 4) invalid('tiers')
  const amounts = rates.map((n) => money(n, 'tiers'))
  if (amounts.some((n) => !n)) invalid('tiers')
  return { '1': amounts[0], '2': amounts[1], '3': amounts[2], '4': amounts[3] }
}
export function participants(form: FormData, kind: TiomanKind, allowPrefill = false) {
  const list = json(form, 'participants')
  if (!Array.isArray(list) || !list.length || list.length > 1000) invalid('participants')
  const seen = new Set<string>()
  return list.map((diver) => {
    if (!diver || typeof diver !== 'object') invalid('participants')
    const name = text(diver.name ?? '', 200, 'participants')
    if (!allowPrefill && !name) invalid('participants')
    const address = email(diver.email, 'participantEmail')
    if (!allowPrefill && !address) invalid('participantEmail')
    if (address) {
      if (seen.has(address.toLowerCase())) invalid('duplicateEmail')
      seen.add(address.toLowerCase())
    }
    const priceMinor = money(diver.price, 'price')
    if (!priceMinor) invalid('price')
    const half = Math.ceil(priceMinor / 2)
    const depositMinor = diver.deposit == null || diver.deposit === '' ? half : money(diver.deposit, 'deposit')
    if (depositMinor > priceMinor || (kind !== 'fun_dive' && depositMinor !== half)) invalid('deposit')
    return { id: randomUUID(), name, email: address, priceMinor, depositMinor }
  })
}

export function holdDeadline(form: FormData) {
  const day = value(form, 'deadline')
  if (!validDay(day) || day < localCalendarDate(new Date(), 'Asia/Kuala_Lumpur')) invalid('deadline')
  return day
}
