import { localCalendarDate } from './payment-schedule'

export function bookingToday(now = new Date()): string {
  return localCalendarDate(now, 'Asia/Kuala_Lumpur')
}

// Validate calendar input only. Age and participation rules remain Iris's decision.
export function validBookingDob(value: unknown, now = new Date()): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const day = new Date(value + 'T00:00:00Z')
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value && value <= bookingToday(now)
}

export function validEmergencyPhone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 40 || /[^0-9+ ().-]/.test(value)) return false
  const number = value.trim()
  if (!/^\+? *(?:\d|\(\d+\))(?:[ .-]?(?:\d|\(\d+\)))*$/.test(number)) return false
  const digits = number.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15 && /[1-9]/.test(digits) &&
    (!number.startsWith('+') || !digits.startsWith('0'))
}

export function validPolicyId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)
}

export function completeBookingPolicy<T extends { id: string; bodyEn: string; bodyZh: string }>(
  policy: T | undefined,
): policy is T {
  return !!policy && validPolicyId(policy.id) && !!policy.bodyEn.trim() && !!policy.bodyZh.trim()
}
