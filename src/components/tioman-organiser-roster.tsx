'use client'

import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { useLocale, pick, type Locale } from '@/lib/use-locale'
import { openOrganiserRoster, confirmOrganiserRoster } from '@/lib/tioman-public-roster-actions'
import type { RosterResponse } from '@/lib/tioman-public-roster'
import { kindLabels } from '@/lib/tioman-options'
import { documentMoney } from '@/lib/tioman-document-format'
import styles from './tioman-organiser-roster.module.css'

function watchLink(change: () => void) {
  window.addEventListener('hashchange', change)
  return () => window.removeEventListener('hashchange', change)
}

export default function OrganiserRoster() {
  const locale = useLocale()
  const token = useSyncExternalStore<string | null>(
    watchLink,
    () => window.location.hash.slice(1),
    () => null,
  )
  return (
    <main className={styles.page} data-locale-managed>
      <section className={styles.card} aria-labelledby="roster-title">
        <header className={styles.heading}>
          <h1 id="roster-title">{pick(locale, 'Your group’s divers', '你的团组名单')}</h1>
        </header>
        <RosterForm key={token} token={token} locale={locale} />
      </section>
    </main>
  )
}

function dateRange(startDay: string, endDay: string, locale: Locale) {
  const formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  return formatter.formatRange(new Date(startDay + 'T00:00:00Z'), new Date(endDay + 'T00:00:00Z'))
}

function RosterForm({ token, locale }: { token: string | null; locale: Locale }) {
  const [view, setView] = useState<RosterResponse | null>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const t = (en: string, zh: string) => pick(locale, en, zh)
  useEffect(() => {
    let active = true
    if (token) {
      openOrganiserRoster(token)
        .then((result) => {
          if (active) setView(result)
        })
        .catch(() => {
          if (active) setView({ status: 'retry' })
        })
    }
    return () => {
      active = false
    }
  }, [token, attempt])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token || sending || view?.status !== 'open') return
    const data = new FormData(event.currentTarget)
    const names = data.getAll('name'),
      emails = data.getAll('email')
    const entries = view.places.map(({ id }, index) => ({ id, name: names[index], email: emails[index] }))
    setError('')
    setSending(true)
    try {
      const result = await confirmOrganiserRoster(token, entries)
      if (result.status === 'invalid' || result.status === 'review' || result.status === 'retry') {
        setError(result.status)
      } else {
        setView(result)
      }
    } catch {
      setError('retry')
    } finally {
      setSending(false)
    }
  }

  const status = token === '' ? 'unavailable' : (view?.status ?? 'loading')
  if (!token || view?.status !== 'open') {
    const messages: Record<string, [string, string]> = {
      loading: ['Opening your roster…', '正在打开名单…'],
      unavailable: [
        'This link is closed or incomplete. Ask Iris for your current link.',
        '链接已关闭或不完整。请向 Iris 索取当前链接。',
      ],
      paused: [
        'Please contact Iris to confirm the hold before submitting your roster.',
        '请先联系 Iris 确认保留名额，再提交名单。',
      ],
      submitted: ['Iris has received your roster.', 'Iris 已收到你的名单。'],
      alreadySubmitted: [
        'Iris already has a submitted roster for this link. Contact her to make any changes.',
        '此链接的名单已经提交给 Iris。如需修改，请联系她。',
      ],
      retry: ['Your roster could not be loaded. Please try again.', '名单暂时无法打开，请重试。'],
    }
    return (
      <div className={styles.body} data-roster-status={status} aria-live="polite">
        <p>{t(...(messages[status] ?? messages.retry))}</p>
        {status === 'submitted' && (
          <p>{t('Contact Iris if a diver’s details need changing.', '如需更正潜水员资料，请联系 Iris。')}</p>
        )}
        {status === 'retry' && (
          <button className="btn btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
            {t('Try again', '重试')}
          </button>
        )}
      </div>
    )
  }

  const count = view.locked.length + view.places.length
  return (
    <div className={styles.body} data-roster-status="open">
      <p className={styles.activity}>
        {t(...kindLabels[view.kind])} · {dateRange(view.startDay, view.endDay, locale)}
        {' · '}
        <span className={styles.placeCount}>
          {t(count === 1 ? '1 place' : count + ' places', count + ' 个名额')}
        </span>
      </p>
      {!!view.locked.length && (
        <section>
          <h2>{t('Already on your roster', '已提交的潜水员')}</h2>
          <ul className={styles.locked}>
            {view.locked.map((diver, i) => (
              <li data-confirmed-diver key={i}>
                {diver.name}
                {diver.email && <span>{diver.email}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <form onSubmit={submit} className={styles.form}>
        <p>
          {t(
            'Check each diver’s name and individual email before sending the list to Iris.',
            '请核对每位潜水员的姓名和个人邮箱，再将名单提交给 Iris。',
          )}
        </p>
        {view.places.map((place, index) => (
          <fieldset key={place.id} data-place>
            <legend>
              {t(
                'Diver ' + (view.locked.length + index + 1),
                '第 ' + (view.locked.length + index + 1) + ' 位潜水员',
              )}
            </legend>
            <p className={styles.quote}>
              <span>
                {t('Agreed fee', '商定费用')} {documentMoney(place.priceMinor)}
              </span>
              <span>
                {t('Deposit', '订金')} {documentMoney(place.depositMinor)}
              </span>
            </p>
            <div className={styles.fields}>
              <label>
                {t('Name', '姓名')}
                <input name="name" defaultValue={place.name} autoComplete="off" maxLength={200} required />
              </label>
              <label>
                {t('Individual email', '个人邮箱')}
                <input
                  name="email"
                  defaultValue={place.email}
                  autoComplete="off"
                  type="email"
                  maxLength={254}
                  required
                />
              </label>
            </div>
          </fieldset>
        ))}
        {error && (
          <p className={styles.error} role="alert">
            {error === 'review'
              ? t(
                  'Please ask Iris to check the roster before trying again.',
                  '请先联系 Iris 核对名单，再次提交。',
                )
              : error === 'invalid'
                ? t(
                    'Check every name and use a different individual email for each diver.',
                    '请核对每位潜水员的姓名，并分别填写各自的邮箱。',
                  )
                : t('We could not confirm submission. Please try again.', '暂时无法确认提交结果，请重试。')}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={sending}>
          {sending ? t('Submitting…', '正在提交…') : t('Submit roster', '提交名单')}
        </button>
      </form>
    </div>
  )
}
