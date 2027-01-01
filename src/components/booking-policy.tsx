'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { pick, type Locale } from '@/lib/use-locale'
import { PolicyBlocks } from './policy-view'

export type PolicyText = { id: string; version: number; bodyEn: string; bodyZh: string }

export function BookingPrivacy({ privacy, locale }: { privacy: PolicyText; locale: Locale }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const t = (en: string, zh: string) => pick(locale, en, zh)
  const title = t('Privacy policy', '隐私政策')
  return <>
    <button className="privacy-link" type="button" aria-haspopup="dialog" aria-controls="booking-privacy"
      onClick={() => {
        if (!dialog.current || !body.current) return
        dialog.current.showModal()
        body.current.scrollTop = 0
        body.current.focus({ preventScroll: true })
      }}>{title}</button>
    <dialog id="booking-privacy" ref={dialog} className="booking-policy-dialog" aria-labelledby="privacy-title">
      <div className="policy-bar">
        <h2 id="privacy-title">{title}<small>{t('Version', '版本')} {privacy.version}</small></h2>
        <button type="button" className="policy-close" aria-label={t('Close', '关闭')}
          onClick={() => dialog.current?.close()}>×</button>
      </div>
      <div ref={body} className="policy-body" role="region" tabIndex={0} aria-labelledby="privacy-title">
        {t(privacy.bodyEn, privacy.bodyZh)}
      </div>
    </dialog>
  </>
}

export default function BookingPolicy({ refund, terms, locale }: {
  refund: PolicyText
  terms: PolicyText
  locale: Locale
}) {
  const t = (en: string, zh: string) => pick(locale, en, zh)
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [accepted, setAccepted] = useState(false)
  const [step, setStep] = useState<'refund' | 'terms' | null>(null)
  const first = step === 'refund'
  const policy = first ? refund : terms

  function review(source: HTMLElement) {
    opener.current = source
    setStep('refund')
  }

  // The native close event can arrive after the diver has opened a new review.
  function closeReview() {
    dialog.current?.close()
    setStep(null)
    opener.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!step || !dialog.current || !body.current) return
    if (!dialog.current.open) dialog.current.showModal()
    body.current.scrollTop = 0
    body.current.focus({ preventScroll: true })
  }, [step])

  return <>
    <button id="booking-policies" type="button" className="booking-policy" aria-haspopup="dialog"
      aria-controls="booking-policy-dialog" onClick={event => review(event.currentTarget)}>
      <svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 2.5h9l6 6v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-17a2 2 0 0 1 2-2Z M15 3v6h5.5" />
        <g className="policy-lines">
          <path pathLength="1" d="M8 8h3" />
          <path pathLength="1" d="M8 12.5h9" />
          <path pathLength="1" d="M8 17h6" />
        </g>
      </svg>
      {t('Read refund policy & terms', '查看退款政策与条款')}
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m6 3 6 6-6 6" />
      </svg>
    </button>
    <div className="form-group form-consent policy-consent">
      <label>
        <input type="checkbox" name="accept_policy" autoComplete="off" required checked={accepted}
          aria-controls="booking-policy-dialog" aria-describedby={accepted ? undefined : 'policy-hint'}
          onChange={event => {
            if (event.currentTarget.checked) review(event.currentTarget)
            else setAccepted(false)
          }} />
        {t('I accept the refund policy and booking terms.', '我接受退款政策与预订条款。')} *
      </label>
      <span hidden id="policy-hint">{t('Opens both documents for review before you accept.', '勾选后会先显示两份文件，供你阅读并确认。')}</span>
    </div>

    <dialog ref={dialog} id="booking-policy-dialog" className="booking-policy-dialog"
      aria-labelledby="policy-title" lang={locale === 'zh' ? 'zh-CN' : 'en'}
      onCancel={event => {
        event.preventDefault()
        closeReview()
      }}>
      {step && <>
        <div className="policy-bar">
          <h2 id="policy-title">
            {first ? t('Refund policy', '退款政策') : t('Terms of booking', '预订条款')}
            <small>{first ? 1 : 2} / 2 · {t('Version', '版本')} {policy.version}</small>
          </h2>
          <button type="button" className="policy-close" aria-label={t('Close', '关闭')} onClick={closeReview}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 4l12 12M16 4 4 16" />
            </svg>
          </button>
        </div>
        <div ref={body} className="policy-body" role="region" tabIndex={0} aria-labelledby="policy-title">
          <PolicyBlocks text={t(policy.bodyEn, policy.bodyZh)} heading="h3" />
        </div>
        <div className="policy-actions">
          {first ? (
            <button type="button" className="btn btn-primary policy-next" onClick={() => setStep('terms')}>
              {t('Read booking terms', '查看预订条款')} →
            </button>
          ) : <>
            <button type="button" className="policy-back" onClick={() => setStep('refund')}>{t('Back', '返回')}</button>
            <button type="button" className="btn btn-primary policy-accept" onClick={() => {
              setAccepted(true)
              closeReview()
            }}>{accepted ? t('Done', '完成') : t('I accept both', '我接受这两项条款')}</button>
          </>}
        </div>
      </>}
    </dialog>
  </>
}
