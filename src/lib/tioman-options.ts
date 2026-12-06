import type { TiomanKind } from '@/db/schema'

const interests: Record<string, TiomanKind> = {
  'course-open-water': 'open_water',
  'course-advanced-open-water': 'advanced_open_water',
  'course-scuba-refresher': 'refresher',
  'course-other': 'other_course',
  'trip-tioman-island': 'fun_dive',
}
export function tiomanInquiryKind(detail: string | null) {
  return detail && Object.hasOwn(interests, detail) ? interests[detail] : null
}
export const courseTierDefaults: Partial<Record<TiomanKind, string[]>> = {
  open_water: ['1800', '1700', '1400', '1400'],
  advanced_open_water: ['1650', '1550', '1250', '1250'],
}
export const kindLabels: Record<TiomanKind, [string, string]> = {
  open_water: ['Open Water Diver', '开放水域潜水员'],
  advanced_open_water: ['Advanced Open Water', '进阶开放水域潜水员'],
  refresher: ['Scuba refresher', '潜水复习'],
  fun_dive: ['Fun dive', '休闲潜水'],
  other_course: ['Other course', '其他课程'],
}
