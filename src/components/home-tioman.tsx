'use client'

import Link from 'next/link'
import { useLocale } from '@/lib/use-locale'
import type { getHomeTiomanListing } from '@/lib/trips'

export default function HomeTioman({ listing }: { listing: NonNullable<Awaited<ReturnType<typeof getHomeTiomanListing>>> }) {
  const zh = useLocale() === 'zh'
  const summary = zh ? listing.summaryZh : listing.summaryEn
  return (
    <section className="pilot-tioman" aria-labelledby="pilot-tioman-title" data-locale-managed>
      <div className="pilot-reading">
        <p className="pilot-availability">{zh ? '按需安排' : 'On request'}</p>
        <h2 id="pilot-tioman-title">{zh ? listing.titleZh || listing.titleEn : listing.titleEn}</h2>
        {summary && <p>{summary}</p>}
        <Link className="pilot-text-link" href="/trips">{zh ? '了解刁曼岛潜水' : 'Explore Tioman diving'} <span aria-hidden="true">↗</span></Link>
      </div>
    </section>
  )
}
