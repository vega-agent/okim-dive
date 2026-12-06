import { sql } from 'drizzle-orm'
import type { SalesMode } from './trip-sales'
import type { transactionDb } from '@/db'
import { localCalendarDate } from './payment-schedule'

export type CalendarTransaction = Parameters<Parameters<NonNullable<typeof transactionDb>['transaction']>[0]>[0]
export const IRIS_INSTRUCTOR_ID = '3149ed15-1a07-43bd-8667-762836934d60'

type InstructorDates = {
  instructorId: string
  startDay: string
  endDay: string
  excludeActivityId?: string
  excludeTripId?: string
  excludeVisitId?: string
}
export type CalendarConflict = { kind: 'activity' | 'trip'; id: string; startDay: string; endDay: string }

export async function lockInstructorCalendar(tx: CalendarTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('okim-instructor-calendar'))`)
}

type Departure = { id: string; status: string; salesMode: SalesMode }

function occupiesIris(trip: Departure) {
  return trip.salesMode === 'scheduled' && ['open', 'full', 'departed'].includes(trip.status)
}

export async function checkInstructorDates(tx: CalendarTransaction, input: InstructorDates): Promise<CalendarConflict[]> {
  // READ COMMITTED takes a fresh snapshot for the statement after the lock wait.
  await lockInstructorCalendar(tx)
  const {instructorId,startDay,endDay,excludeTripId,excludeActivityId} = input
  const activities = await tx.execute<CalendarConflict>(sql`
    select 'activity' as kind, a.id, a.start_day::text as "startDay", a.end_day::text as "endDay"
    from tioman_activities a
    where a.instructor_id = ${instructorId} and a.id is distinct from ${excludeActivityId ?? null}
      and a.start_day <= ${endDay}::date and a.end_day >= ${startDay}::date
      and exists (select 1 from tioman_parties p where p.activity_id = a.id and p.hold_status <> 'released'
        and (exists (select 1 from tioman_participants d where d.party_id=p.id and d.delivery_state='active')
          or not exists (select 1 from tioman_participants d where d.party_id=p.id)))
    union all
    select 'activity', v.id, v.start_day::text, v.end_day::text
    from tioman_visits v
    where v.instructor_id = ${instructorId} and v.id is distinct from ${input.excludeVisitId ?? null}
      and v.cancelled_at is null and v.start_day <= ${endDay}::date and v.end_day >= ${startDay}::date
    order by "startDay", id`)
  if (instructorId !== IRIS_INSTRUCTOR_ID) return activities.rows

  // Legacy timestamps store UTC without a TZ. Convert the instant to the
  // departure's own civil day before applying inclusive day bounds.
  const departures = await tx.execute<CalendarConflict>(sql`
    select 'trip' as kind, id, start_day::text as "startDay", end_day::text as "endDay" from (
      select id,
        ((travel_start at time zone 'UTC') at time zone departure_timezone)::date as start_day,
        ((travel_end at time zone 'UTC') at time zone departure_timezone)::date as end_day
      from trips where sales_mode='scheduled' and status in ('open','full','departed') and id is distinct from ${excludeTripId ?? null}
    ) departure
    where start_day <= ${endDay}::date and end_day >= ${startDay}::date order by start_day, id`)
  return [...activities.rows,...departures.rows]
}

export async function checkDepartureDates(tx: CalendarTransaction, trip: Departure & {
  travelStart: Date | null; travelEnd: Date | null; departureTimezone: string
}) {
  if (!occupiesIris(trip)) return
  if (!trip.travelStart || !trip.travelEnd) return {status:'dates_required'} as const
  const conflicts = await checkInstructorDates(tx, {
    instructorId: IRIS_INSTRUCTOR_ID, excludeTripId: trip.id,
    startDay: localCalendarDate(trip.travelStart,trip.departureTimezone),
    endDay: localCalendarDate(trip.travelEnd,trip.departureTimezone),
  })
  if (conflicts.length) return {status:'conflict',conflicts} as const
}
