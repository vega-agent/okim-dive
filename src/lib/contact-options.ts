export const courseOptions = [
  ['course-open-water', 'Open Water Diver'],
  ['course-advanced-open-water', 'Advanced Open Water'],
  ['course-scuba-refresher', 'Scuba Refresher'],
  ['course-other', 'Other course'],
] as const

export function isStaticContactInterest(value: string) {
  return value === 'trip-other' || value === 'not-sure' || value === 'general-question'
    || courseOptions.some(([course]) => course === value)
}

export type ContactTripOption = { value: string; titleEn: string; titleZh: string }
