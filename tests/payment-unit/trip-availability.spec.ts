import { expect, test } from '@playwright/test'
import { publicTripStatus } from '../../src/lib/trip-availability'

const scheduled = {
  salesMode: 'scheduled', status: 'open', capacity: 2, locationKey: 'Bali',
  departureTimezone: 'Asia/Kuala_Lumpur',
  travelStart: new Date('2028-02-28T16:00:00Z'),
  travelEnd: new Date('2028-03-02T03:00:00Z'),
} as Parameters<typeof publicTripStatus>[0]

const today = '2028-02-28'

test('legacy departure without an end date is closed', () => {
  expect(publicTripStatus({ ...scheduled, travelEnd: null }, 0, true, today)).toBe('booking_closed')
})

test('reversed departure is closed', () => {
  const travelEnd = new Date('2028-02-28T15:00:00Z')
  expect(publicTripStatus({ ...scheduled, travelEnd }, 0, true, today)).toBe('booking_closed')
})

test('complete departure follows local start day and capacity', () => {
  expect(publicTripStatus(scheduled, 1, true, today)).toBe('open')
  expect(publicTripStatus(scheduled, 2, true, today)).toBe('full')
  expect(publicTripStatus({ ...scheduled, status: 'full' }, 0, true, today)).toBe('full')
  expect(publicTripStatus(scheduled, 0, true, '2028-02-29')).toBe('booking_closed')
})

test('on-demand trips remain on request without dates', () => {
  expect(publicTripStatus({ ...scheduled, salesMode: 'on_demand', travelStart: null, travelEnd: null }, 0, false, today)).toBe('on_request')
})
