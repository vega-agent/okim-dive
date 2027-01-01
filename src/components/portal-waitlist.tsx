'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Locale } from '@/lib/use-locale'
import { getWaitlistLink, updateWaitlist } from '@/lib/trip-waitlist-actions'
import PortalDialog from './portal-dialog'
import type { PortalTrip } from './portal-trips'

type Entry = PortalTrip['waitlist'][number]

const active = (row: Entry) => row.status === 'waiting' || row.status === 'offered'

// One clipboard for all open trip cards, including the manual-copy fallback.
export function useWaitlistClipboard() {
  const [copy, setCopy] = useState<{ tripId: string; turnId: string; id: string; manual?: string } | null>(null)
  const [copying, setCopying] = useState(false)
  return { copy, setCopy, copying, setCopying }
}

export default function PortalWaitlist({ trip, locale, clipboard }: {
  trip: PortalTrip; locale: Locale; clipboard: ReturnType<typeof useWaitlistClipboard>
}) {
  const router = useRouter()
  const t = (en: string, zh: string) => locale === 'zh' ? zh : en
  const list = useRef<HTMLDetailsElement>(null)
  const { copy, setCopy, copying, setCopying } = clipboard
  const [saving, setSaving] = useState(false)
  const pending = saving || copying
  const [decline, setDecline] = useState<Entry | null>(null)
  const [error, setError] = useState<'stale' | 'failed' | null>(null)
  const queue = trip.waitlist.filter(active)
  const history = trip.waitlist.filter(row => !active(row))
  const date = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-GB',
    { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })}</time>

  function stale() {
    setError('stale')
    router.refresh()
  }

  async function save(row: Entry, action: 'contact' | 'decline') {
    if (pending) return
    setSaving(true)
    setError(null)
    setCopy(null)
    const form = new FormData()
    form.set('tripId', row.tripId)
    form.set('inquiryId', row.id)
    form.set('turnId', row.turnId ?? '')
    form.set('startsAt', row.startsAt ?? '')
    form.set('action', action)
    try {
      const result = await updateWaitlist(form)
      if (result.status === 'stale') stale()
    } catch {
      setError('failed')
    } finally {
      setDecline(null)
      setSaving(false)
    }
  }

  async function share({ tripId, id, turnId, startsAt, expiresAt }: Entry) {
    if (pending || !turnId) return
    setCopying(true)
    setError(null)
    setCopy(null)
    try {
      const link = getWaitlistLink(trip.slug, { tripId, id, turnId, startsAt, expiresAt })
      try {
        // Start writing within the tap gesture on Safari, while the server checks the turn.
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
          const text = link.then(url => {
            if (!url) throw Error('Stale turn')
            return new Blob([url], { type: 'text/plain' })
          })
          await Promise.all([text, navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])])
        } else {
          const url = await link
          if (!url) return stale()
          await navigator.clipboard.writeText(url)
        }
        if (list.current?.open) setCopy({ tripId, turnId, id })
      } catch {
        const url = await link
        if (!url) return stale()
        if (list.current?.open) setCopy({ tripId, turnId, id, manual: url })
      }
    } catch {
      setError('failed')
    } finally {
      setCopying(false)
    }
  }

  const labels = {
    waiting: t('Waiting', '候补中'), offered: t('Priority booking', '优先预订'), closed: t('Closed', '已结束'),
    booked: t('Booked', '已预订'), handled: t('Previously handled', '曾标记为已处理'),
    declined: t('Declined', '已放弃'), expired: t('Expired', '已过期'),
  }
  const render = (row: Entry, index: number) => {
    const current = active(row)
    const offered = row.status === 'offered'
    return <article key={row.id} className={'portal-booking-compact' + (current ? ' waitlist-active' : '')}
      tabIndex={-1} data-needs-contact={row.needsContact || undefined}>
      <div className="portal-booking-compact-head">
        <strong>{current && (index + 1) + '. '}{row.name}</strong>
        <span className={'status-badge tone-' + (offered ? 'pending' : 'neutral')}>{labels[row.status]}</span>
        {current && !row.needsContact && <span className="status-badge tone-ok">{t('Contacted', '已联系')}</span>}
        {row.bookingId && <span>{row.bookingId}</span>}
      </div>
      <p className="portal-booking-meta">{row.email}{row.whatsapp && ' · WhatsApp ' + row.whatsapp}</p>
      {row.expiresAt && <p className="waitlist-deadline">{t('Book before ', '预订截止时间 ')}{date(row.expiresAt)} {t('Malaysia time', '（马来西亚时间）')}</p>}
      {current && <div className="portal-trip-actions">
        {offered && <button type="button" className="btn btn-primary btn-compact" disabled={pending} onClick={() => share(row)}>{t('Copy private link', '复制专属链接')}</button>}
        <button type="button" className="btn btn-secondary btn-compact" disabled={pending} onClick={() => save(row, 'contact')}>{t('Log contact', '记录联系')}</button>
        <button type="button" className="btn btn-secondary btn-compact" disabled={pending} onClick={() => setDecline(row)}>{t('Record decline', '记录放弃')}</button>
      </div>}
      {offered && copy?.tripId === trip.id && copy.id === row.id && copy.turnId === row.turnId && (copy.manual
        ? <label>{t('Copy this private link manually.', '请手动复制此专属链接。')}
            <input readOnly value={copy.manual} onFocus={e => e.target.select()} />
          </label>
        : <p role="status">{t('Copied. Send it only to this diver, then log the contact.', '已复制。请只发给这位潜水员，发送后再记录联系。')}</p>)}
      {row.contacts.length > 0 && <details className="portal-payment-history">
        <summary>{t('Contact history', '联系记录')} ({row.contacts.length})</summary>
        {row.contacts.map(({ at, turnId }, i) => <p className="portal-booking-meta" key={i}>
          {turnId ? t('During priority', '优先预订期间') : t('While waiting', '候补期间')} · {date(at)} {t('Malaysia time', '（马来西亚时间）')}
        </p>)}
      </details>}
    </article>
  }

  return <details ref={list} className="portal-waitlist" id={'waitlist-' + trip.id} onToggle={event => {
    if (!event.currentTarget.open && copy?.tripId === trip.id) setCopy(null)
  }}>
    <summary>{queue.length ? t(`Waitlist (${queue.length})`, `候补名单（${queue.length}）`) : t('Waitlist history', '候补记录')}
      <span className="portal-fold-chevron" aria-hidden="true" /></summary>
    {error && <p role="alert">{error === 'stale'
      ? t('The waitlist changed. Check the current turn.', '候补名单已变动，请核对当前顺序。')
      : t('Couldn’t confirm. Refresh and check before trying again.', '无法确认，请刷新并核对后再试。')}</p>}
    {queue.some(row => row.status === 'offered') && <p>{t('Send the link directly. The 72-hour window starts when the seat opens.', '请私下发送链接。72 小时从名额空出时开始计算。')}</p>}
    {queue.map(render)}
    {history.length > 0 && (queue.length
      ? <details className="waitlist-history"><summary>{t('Waitlist history', '候补记录')} ({history.length})</summary>{history.map(render)}</details>
      : history.map(render))}
    {decline && <PortalDialog open pending={pending} title={t('Record decline', '记录放弃')} closeLabel={t('Close', '关闭')} onClose={() => setDecline(null)}>
      <p className="portal-dialog-context">{decline.name} · {decline.email}</p>
      <p>{decline.status === 'offered'
        ? t('This ends their turn immediately and frees the seat for the next diver.', '这位潜水员的优先预订权将立即失效，名额会让给下一位。')
        : t('This removes the diver from the waitlist.', '这位潜水员将退出候补名单。')}</p>
      <div className="portal-dialog-actions">
        <button type="button" disabled={pending} className="btn btn-secondary" onClick={() => setDecline(null)}>{t('Back', '返回')}</button>
        <button type="button" disabled={pending} className="btn btn-danger-solid" onClick={() => save(decline, 'decline')}>{t('Confirm decline', '确认放弃')}</button>
      </div>
    </PortalDialog>}
  </details>
}
