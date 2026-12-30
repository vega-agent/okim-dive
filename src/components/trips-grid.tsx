'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { Trip } from '@/lib/trips'
import { useLocale, type Locale } from '@/lib/use-locale'

import { publicStatusLabels } from '@/lib/trip-availability'

function badge(trip: Trip, locale: Locale) {
  if (trip.sample) return locale === 'zh' ? '示例行程' : 'Sample trip'
  return publicStatusLabels[trip.status][locale === 'zh' ? 1 : 0]
}

function facts(copy: Trip['en'], zh: boolean) {
  return [
    [zh ? '出发日期' : 'Travel dates', copy.travelDates],
    [zh ? '时长' : 'Duration', copy.duration],
    [zh ? '难度' : 'Difficulty', copy.difficulty],
    [zh ? '团体人数' : 'Group size', copy.groupSize],
  ].filter(([, value]) => value)
}

function TripDialog({ trip, locale, onClose }: { trip: Trip; locale: Locale; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const zh = locale === 'zh'
  const copy = trip[locale]
  const rows = facts(copy, zh)
  const rules = [
    [zh ? '订金：' : 'Deposit:', copy.deposit],
    [zh ? '尾款：' : 'Balance:', copy.balance],
    [zh ? '取消政策：' : 'Cancellation:', copy.cancellation],
    [zh ? '报名要求：' : 'Requirements:', [...copy.requirementLines, copy.requirements].filter(Boolean).join(zh ? '；' : '; ')],
  ].filter(([, value]) => value)
  const sections = [
    { title: zh ? '亮点' : 'Highlights', items: copy.highlights },
    { title: trip.sample ? (zh ? '示例行程' : 'Sample itinerary') : (zh ? '行程安排' : 'Itinerary'), items: copy.itinerary },
    { title: zh ? '费用包含' : 'Included', items: copy.included },
    { title: zh ? '额外费用' : 'Additional costs', items: copy.additionalCosts, className: 'trip-dialog-section-costs' },
  ]

  return (
    <dialog ref={dialog} className="trip-dialog" aria-labelledby="trip-dialog-title"
      aria-describedby={copy.summary ? 'trip-dialog-summary' : undefined} onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <div className="trip-dialog-body">
        <button className="trip-dialog-close" type="button" aria-label={zh ? '关闭行程详情' : 'Close trip details'} onClick={() => dialog.current?.close()}>×</button>
        <header className="trip-dialog-header">
          <p className="trip-dialog-status">{badge(trip, locale)}{copy.location && <> · {copy.location}</>}</p>
          <h2 id="trip-dialog-title">{copy.title}</h2>
          {copy.summary && <p id="trip-dialog-summary" className="trip-dialog-summary">{copy.summary}</p>}
        </header>
        <div className="trip-dialog-sections">
          {(rows.length > 0 || copy.cost || copy.costBasis) && <dl className="trip-facts trip-dialog-section trip-dialog-section-facts">
            {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            {(copy.cost || copy.costBasis) && <div><dt>{zh ? '费用' : 'Cost'}</dt><dd>{copy.cost}{copy.costBasis && <small> {copy.costBasis}</small>}</dd></div>}
          </dl>}
          {sections.map(({ title, items, className }) => items?.length ? (
            <section key={title} className={`trip-dialog-section ${className ?? ''}`}>
              <h3>{title}</h3><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
            </section>
          ) : null)}
          {rules.length > 0 && <section className="trip-dialog-section trip-dialog-section-rules">
            <h3>{trip.sample ? (zh ? '示例安排详情' : 'Sample planning details') : (zh ? '安排详情' : 'Planning details')}</h3>
            <ul className="trip-rules">{rules.map(([label, value]) => <li key={label}><strong>{label}</strong> {value}</li>)}</ul>
          </section>}
        </div>
        <div className="trip-dialog-footer">
          {copy.notes && <p className={trip.sample ? 'trip-note trip-note-sample' : 'trip-note'}>{copy.notes}</p>}
          <Link prefetch={false} className="btn btn-primary" href={trip.enquiryHref}>{copy.inquiryLabel || (zh ? '咨询此行程' : 'Ask about this trip')}</Link>
        </div>
      </div>
    </dialog>
  )
}

export default function TripsGrid({ trips }: { trips: Trip[] | null }) {
  const locale = useLocale()
  const zh = locale === 'zh'
  const [selected, setSelected] = useState<Trip | null>(null)
  const details = zh ? '查看详情' : 'View Details'
  return (
    <div className="trips-grid" data-locale-managed>
      {trips === null && <p className="trip-data-error">{zh ? '行程信息暂时无法加载。' : 'Trip information is temporarily unavailable.'}</p>}
      {trips?.length === 0 && <p>{zh ? '目前没有已发布的行程。' : 'No trips are currently listed.'}</p>}
      {trips?.map((trip, index) => {
        const copy = trip[locale]
        const rows = facts(copy, zh)
        return (
          <article key={trip.id} className={`trip-card${index === 0 ? ' featured' : ''}`}>
            <div className="trip-badge">{badge(trip, locale)}</div>
            <div className="trip-header">
              <h3>{copy.title}</h3>
              {copy.location && <span className="trip-location">{copy.location}</span>}
            </div>
            <div className="trip-content">
              {copy.summary && <p>{copy.summary}</p>}
              {rows.length > 0 && <ul className="trip-details">
                {rows.map(([label, value]) => <li key={label}><strong>{label}{zh ? '：' : ':'}</strong> {value}</li>)}
              </ul>}
              {trip.detailHref
                ? <Link prefetch={false} className="btn btn-primary" href={trip.detailHref}>{details}</Link>
                : <button className="btn btn-primary trip-details-trigger" type="button" data-trip-id={trip.slug} onClick={() => setSelected(trip)}>{details}</button>}
            </div>
          </article>
        )
      })}
      {selected && <TripDialog trip={selected} locale={locale} onClose={() => setSelected(null)} />}
    </div>
  )
}
