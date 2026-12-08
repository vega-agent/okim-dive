'use client'

import { useLocale } from '@/lib/use-locale'

export default function CourseStartingPrice({ price }: { price: string }) {
  const locale = useLocale()
  return <strong data-locale-managed>{locale === 'zh' ? price + ' 起' : 'From ' + price}</strong>
}
