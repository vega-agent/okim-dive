import { localCalendarDate } from './payment-schedule'
import { isScheduledDeparture } from './trip-sales'
import type { trips } from '../db/schema'

type Trip = typeof trips.$inferSelect
export type PublicTripStatus = Trip['status'] | 'booking_closed'

export const publicStatusLabels: Record<PublicTripStatus, readonly [string, string]> = {
  draft: ['Planned', '计划中'],
  open: ['Open', '开放预订'],
  on_request: ['On request', '按需安排'],
  full: ['Full', '已满'],
  departed: ['Departed', '已出发'],
  completed: ['Completed', '已完成'],
  cancelled: ['Cancelled', '已取消'],
  booking_closed: ['Booking closed', '已关闭预订'],
}

export function publicTripStatus(trip: Trip, consumed: number, hasSchedule: boolean, today: string): PublicTripStatus {
  if (trip.status === 'cancelled' || trip.status === 'completed' || trip.status === 'departed') return trip.status
  if (trip.salesMode === 'on_demand') return 'on_request'
  if (trip.status !== 'open' && trip.status !== 'full') return trip.status
  if (!isScheduledDeparture(trip)) return 'on_request'
  if (!hasSchedule || !trip.travelStart || today >= localCalendarDate(trip.travelStart, trip.departureTimezone)) return 'booking_closed'
  return trip.status === 'full' || consumed >= trip.capacity ? 'full' : 'open'
}
