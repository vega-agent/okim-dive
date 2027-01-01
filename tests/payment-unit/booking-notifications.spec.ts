import { test, expect } from '@playwright/test'
import { attemptBookingAcknowledgment, missingAcknowledgment, type AcknowledgmentStatus } from '../../src/lib/booking-notifications'
import { bookingAcknowledgmentContent } from '../../src/lib/emails'
import { bookingDeparture, deriveDisplay, formatTravelDates } from '../../src/lib/trip-display'

const departure = { titleEn: 'Private departure', titleZh: '私人行程', start: '2028-02-29', end: '2028-03-02' }

for (const [end, en, zh] of [
  ['2028-02-29', '29 Feb 2028', '2028年2月29日'],
  ['2028-03-02', '29 Feb – 2 Mar 2028', '2028年2月29日–3月2日'],
  ['2029-01-01', '29 Feb 2028 – 1 Jan 2029', '2028年2月29日–2029年1月1日'],
]) test('trip display uses the departure calendar through ' + end, () => {
  const trip = { titleEn: departure.titleEn, titleZh: departure.titleZh, departureTimezone: 'Asia/Kuala_Lumpur',
    travelStart: new Date('2028-02-28T16:00:00Z'), travelEnd: new Date(end + 'T03:00:00Z'),
    travelDatesEn: 'Wrong', travelDatesZh: '错误', currency: 'MYR', priceAmount: '300', balanceDueDate: null, capacity: 1 }
  const expected = { ...departure, end }
  for (const locale of ['en', 'zh'] as const) {
    const range = locale === 'en' ? en : zh
    expect(deriveDisplay(trip, locale, []).travelDates).toBe(range)
    expect(bookingDeparture(trip)).toEqual(expected)
    expect(formatTravelDates(expected, locale)).toBe(range)
  }
})

test('the same month keeps the short trip date format', () => {
  const dates = { start: '2028-02-25', end: '2028-02-29' }
  expect(formatTravelDates(dates, 'en')).toBe('25–29 Feb 2028')
  expect(formatTravelDates(dates, 'zh')).toBe('2028年2月25–29日')
})

for (const locale of ['en','zh'] as const) test('guest mail includes the reference and omits personal, trip and payment details · '+locale, () => {
  const data = {to:'guest@example.com',locale,customerName:'Named Diver',departure,tripTitle:'Later rename',bookingId:'BKG-345',
    declarations:{dob:'1990-10-11',emergencyPhone:'1258889999',privacyVersionId:'PrivatePolicyId',privacyAccepted:true},
    currency:'MYR',stages:[{id:'first',kind:'deposit' as const,position:1 as const,amountMinor:95800,dueDate:'2027-03-15'}]}
  const guest = bookingAcknowledgmentContent({...data,guest:true})
  expect(guest.html).toContain(data.bookingId)
  expect(guest.html + guest.subject).not.toMatch(/Named Diver|Private departure|私人行程|Later rename|2028|MYR|958|2027-03-15|myokim|1990-10-11|1258889999|PrivatePolicyId|privacyAccepted/)
  if (locale==='en') expect(guest.html + guest.subject).not.toMatch(/[㐀-鿿]/)
  const member = bookingAcknowledgmentContent({...data,guest:false},'https://example.com')
  const title = locale === 'en' ? departure.titleEn : departure.titleZh
  expect(member.subject).toContain(title)
  expect(member.html).toContain(title)
  expect(member.html).toContain(locale === 'en' ? '29 Feb – 2 Mar 2028' : '2028年2月29日–3月2日')
  if (locale==='en') expect(member.html + member.subject).not.toMatch(/[㐀-鿿]/)
  else expect(member.html + member.subject).not.toContain(departure.titleEn)
  expect(member.html).toContain('2027-03-15')
  expect(member.html).toContain('MYR 958.00')
  expect(member.html).toContain('https://example.com/myokim')
  const historic = bookingAcknowledgmentContent({...data,guest:false,departure:null},'https://example.com')
  expect(historic.html + historic.subject).not.toMatch(/Private departure|私人行程|Later rename|2028|undefined|null/)
  expect(historic.html).toContain(data.bookingId)
})

function fixture(result: boolean | Error = true) {
  let claimed = false
  let sends = 0
  let stored: AcknowledgmentStatus = 'unconfirmed'
  const deps = {
    async claimAttempt() { if (claimed) return false; claimed = true; return true },
    async send() { sends++; if (result instanceof Error) throw result; return result },
    async recordOutcome(_id: string, outcome: AcknowledgmentStatus) { stored = outcome },
    async previousOutcome() { return stored },
    suppressed: false,
  }
  return { deps, sends: () => sends, attempt: () => attemptBookingAcknowledgment('BKG-test', {}, deps) }
}

test('duplicate and concurrent booking acknowledgments make one sender call', async () => {
  const f = fixture()
  const outcomes = await Promise.all([f.attempt(), f.attempt()])
  expect(outcomes).toContain('provider_accepted')
  expect(await f.attempt()).toBe('provider_accepted')
  expect(f.sends()).toBe(1)
})

test('provider rejection, exception and local suppression persist different outcomes without retries', async () => {
  for (const response of [false, Error('fake transport')]) {
    const f = fixture(response)
    expect(await f.attempt()).toBe('failed')
    expect(await f.attempt()).toBe('failed')
    expect(f.sends()).toBe(1)
  }
  const f = fixture()
  f.deps.suppressed = true
  expect(await f.attempt()).toBe('suppressed')
  expect(await f.attempt()).toBe('suppressed')
  expect(f.sends()).toBe(0)
})

test('lost process or audit after the claim leaves an unconfirmed outcome and prevents a resend', async () => {
  const beforeSend = fixture()
  await beforeSend.deps.claimAttempt()
  expect(await beforeSend.attempt()).toBe('unconfirmed')
  expect(beforeSend.sends()).toBe(0)
  const afterSend = fixture()
  afterSend.deps.recordOutcome = async () => { throw Error('audit unavailable') }
  expect(await afterSend.attempt()).toBe('unconfirmed')
  expect(await afterSend.attempt()).toBe('unconfirmed')
  expect(afterSend.sends()).toBe(1)
})

test('manual support covers interrupted new bookings before and after claiming while excluding in-flight, audited and legacy rows', () => {
  const createdAt = new Date('2026-01-01T00:00:00Z')
  const now = createdAt.getTime() + 6 * 60_000
  const booking = { requestOperationKey:'request', createdAt, acknowledgmentAttemptedAt:null }
  expect(missingAcknowledgment(booking,false,now)).toEqual({action:'booking_acknowledgment_not_attempted',at:createdAt})
  expect(missingAcknowledgment({...booking,acknowledgmentAttemptedAt:createdAt},false,now)?.action).toBe('booking_acknowledgment_unconfirmed')
  expect(missingAcknowledgment(booking,false,createdAt.getTime())).toBeNull()
  expect(missingAcknowledgment({...booking,acknowledgmentAttemptedAt:new Date(now)},false,now)).toBeNull()
  expect(missingAcknowledgment(booking,true,now)).toBeNull()
  expect(missingAcknowledgment({...booking,requestOperationKey:null},false,now)).toBeNull()
})
