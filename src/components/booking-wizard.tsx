'use client'

import { CheckoutInvitation } from './registration-invitation'

// Guest or signed-in checkout (MVP-SPEC §5): declarations + policy
// acceptance → booking + invoice. Payment evidence is manual via WhatsApp
// (decision #20) — the confirmation explains the next step, no upload UI.
// Bilingual via useLocale (data-driven surface).
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import BookingPolicy, { type PolicyText } from './booking-policy'
import { depositAcknowledgment, diverDeclaration } from '@/lib/policy-kinds'
import { tripRequirementLines, type TripRequirements } from '@/lib/trip-requirements'
import CertificationFields from './certification-fields'
import TripPaymentRows from './trip-payment-rows'
import type { StageInput } from '@/lib/payment-schedule'
import CheckoutEquipment from './checkout-equipment'
import { focusFormResult } from '@/lib/focus-form-result'
import { useHistoryDraft } from '@/lib/use-history-draft'
import { useLocale, pick } from '@/lib/use-locale'
import TransferInstructionsView from './transfer-instructions'
import { requestMagicLink, createBooking, setCustomerLocale, type BookingResult } from '@/lib/booking-actions'

export type BookingWizardProps = {
  unavailable: React.ReactNode
  slug: string
  titleEn: string
  titleZh: string | null
  priceDisplay: string | null
  stages: StageInput[]
  currency: string
  today: string
  requirements: TripRequirements
  requirementsTextEn: string | null
  requirementsTextZh: string | null
  acceptedOffer: string
  authenticated: boolean
  customerName: string
  diverProfile?: { agency?:string; level?:string; agencyOther?:string; levelOther?:string; dives?:number; phone?:string }
  equipmentProfile?: unknown
  sessionEmail: string
  refund: PolicyText
  terms: PolicyText
}

const L = {
  stepDetails: ['Your details', '填写资料'],
  emailLabel: ['Email address', '电子邮件'],
  sendLink: ['Email me a sign-in link', '发送登录链接'],
  sending: ['Sending…', '发送中…'],
  sentTitle: ['Check your email', '请查收邮件'],
  sentIntro: ['Members and invited divers receive a sign-in link at', '会员及受邀潜水员会在此邮箱收到登录链接：'],
  sentExpiry: ['The link expires in 15 minutes and works once. Opening it on another device is fine — it returns you here.', '链接 15 分钟内有效，仅可使用一次。在其他设备打开也没问题——会回到此页面。'],
  resend: ['Resend link', '重新发送'],
  resendWait: ['Resend available in', '后可重新发送'],
  seconds: ['s', '秒'],
  cooldownMsg: ['Please wait a moment before requesting another link.', '请稍候再请求新的链接。'],
  rateMsg: ['Too many links requested. Try again later or contact us.', '请求次数过多，请稍后再试或联系我们。'],
  errorMsg: ['Something went wrong. Please try again.', '出现问题，请重试。'],
  detailsTitle: ['Your diving details', '你的潜水资料'],
  detailsIntro: ['Okim Dive reviews these declarations before the trip. Answer honestly — safety decisions are always made by the instructor.', 'Okim Dive 会在行程前审核这些申报。请如实填写——安全决定始终由教练作出。'],
  nameLabel: ['Full name', '姓名'],
  namePlaceholder: ['As on your certification card', '与认证卡上一致'],
  signedInAs: ['Signed in as', '已登录'],
  whatsappLabel: ['WhatsApp number (optional)', 'WhatsApp 号码（选填）'],
  whatsappPlaceholder: ['For trip coordination', '用于行程协调'],
  certLabel: ['Certification level', '认证等级'],
  certPlaceholder: ['Select your level', '选择你的等级'],
  certOptions: [['Open Water', '开放水域'], ['Advanced Open Water', '进阶开放水域'], ['Rescue Diver', '救援潜水员'], ['Divemaster or above', '潜水长或以上'], ['Other / equivalent', '其他／同等资格']],
  divesLabel: ['Logged dives', '记录潜水次数'],
  divesPlaceholder: ['Approximate number', '大致次数'],
  insuranceLabel: ['I have dive/travel insurance for this trip.', '我已为本次行程购买潜水／旅游保险。'],
  medicalLabel: ['I will complete a medical self-declaration and disclose any conditions that could affect diving.', '我将填写健康自我申报，并披露任何可能影响潜水的状况。'],
  emergencyNameLabel: ['Emergency contact name', '紧急联系人姓名'],
  emergencyNamePlaceholder: ['Next of kin or close contact', '亲属或密切联系人'],
  emergencyPhoneLabel: ['Emergency contact phone', '紧急联系人电话'],
  emergencyPhonePlaceholder: ['With country code', '含国家区号'],
  dobLabel: ['Date of birth', '出生日期'],
  refundHeading: ['Refund policy', '退款政策'],
  version: ['Version', '版本'],
  submitBooking: ['Create booking', '创建预订'],
  submitting: ['Creating…', '创建中…'],
  invalidMsg: ['Please complete all required fields and accept the policies.', '请填写所有必填项并接受政策。'],
  unavailableMsg: ['This trip is not open for booking right now.', '此行程目前不可预订。'],
  fullMsg: ['This trip is full. Register your interest on the trip page and Okim Dive will contact you if a slot opens.', '此行程已满。请在行程页登记意向，如有空位 Okim Dive 会联系你。'],
  unauthMsg: ['Your sign-in expired. Start again with your email.', '登录已过期，请重新用邮箱开始。'],
  doneTitle: ['Booking received', '预订已收到'],
  doneIntro: ['Your place is reserved. Okim Dive will confirm it after verifying the full first deposit.', '已为你保留名额。第一笔订金全部到账后，Okim Dive 会确认你的预订。'],
  bookingIdLabel: ['Booking reference', '预订编号'],
  schedule: ['Payment schedule', '付款安排'],
  payTitle: ['How to pay', '如何付款'],
  payStep1: ['Use your booking reference when paying the deposit.', '支付订金时，请以预订编号作为转账备注。'],
  payStep2: ['Send the transfer screenshot to Iris via WhatsApp.', '通过 WhatsApp 将转账截图发给 Iris。'],
  payStep3: ['Iris records your payment. You can find your receipt in My Okim.', 'Iris 核对并登记付款后，你可以在“我的 Okim”查看收据。'],
  contactLink: ['Contact details for WhatsApp', 'WhatsApp 联系方式'],
  viewMyOkim: ['View My Okim', '前往我的 Okim'],
  backToTrip: ['Back to trip', '返回行程'],
} as const

export function BookingHero() {
  const locale = useLocale()
  return <section className="page-hero trips-hero checkout-hero" data-locale-managed>
    <div className="hero-bg" /><div className="hero-content">
      <h1 className="hero-title">{pick(locale, 'Book your trip', '预订行程')}</h1>
      <p className="hero-subtitle">{pick(locale, 'One diver per booking. Okim Dive confirms your place after the first deposit is paid in full.', '每次预订限一位潜水员。第一笔订金全部到账后，Okim Dive 会确认你的名额。')}</p>
    </div>
  </section>
}

export function BookingAvailability({ full, reserved, slug, titleEn, titleZh }: {
  full: boolean; reserved: boolean; slug: string; titleEn: string; titleZh: string
}) {
  const locale = useLocale()
  const t = (en: string, zh: string) => pick(locale, en, zh)
  return <div className="booking-shell" data-locale-managed><div className="booking-card">
    <h2 className="booking-title">{t(titleEn, titleZh)}</h2>
    <p className="booking-intro">{reserved ? t('You already have a reservation for this trip.', '你已预订此行程。') : full ? t('This trip is full.', '此行程已满员。') : t('Contact Okim Dive to ask about this trip.', '请联系 Okim Dive 咨询此行程。')}</p>
    <Link className="btn btn-primary" href={reserved ? '/myokim' : full ? '/trips/' + slug : '/contact'}>{reserved ? t('View My Okim', '前往我的 Okim') : full ? t('Register interest', '登记意向') : t('Ask about this trip', '咨询此行程')}</Link>
  </div></div>
}

export default function BookingWizard(props: BookingWizardProps) {
  // Decision #33: display follows the browsing language; toggling while
  // signed in persists the customer's stored locale (used for emails).
  const locale = useLocale(
    undefined,
    props.authenticated ? (next) => void setCustomerLocale(next) : undefined,
  )
  const t = (pair: readonly [string, string]) => pick(locale, pair[0], pair[1])
  const [step, setStep] = useState<'email' | 'sent' | 'details' | 'confirmed'>('details')
  const operationKey = useRef('')
  const [loginNotice, setLoginNotice] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const [result, setResult] = useState<Extract<BookingResult, { status: 'created' }> | null>(null)

  const draft = useHistoryDraft(JSON.stringify(['booking', props.slug, props.authenticated, props.sessionEmail]), [
    'guestEmail', 'name', 'whatsapp', 'cert_agency', 'cert_level', 'agency_other', 'level_other',
    'logged_dives', 'emergency_name', 'emergency_phone', 'dob',
  ], saved => {
    operationKey.current = saved.operationKey ?? ''
    setStep('details')
  })
  const saved = draft.initial?.fields

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => setCooldown((c) => c - 1), 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  const sendLink = async (target: string) => {
    setPending(true)
    setLoginNotice(null)
    const res = await requestMagicLink(target, props.slug).catch(() => ({status: 'error' as const}))
    setPending(false)
    if (res.status === 'sent') { setStep('sent'); setCooldown(60) }
    else if (res.status === 'cooldown') { setLoginNotice(t(L.cooldownMsg)); setCooldown(60); setStep('sent') }
    else if (res.status === 'rate_limited') setLoginNotice(t(L.rateMsg))
    else setLoginNotice(t(L.errorMsg))
  }

  const submitDetails = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    ;(form.elements.namedItem('locale') as HTMLInputElement).value = locale
    setPending(true)
    setNotice(null)
    const data = new FormData(form)
    operationKey.current ||= crypto.randomUUID()
    draft.capture(form)
    draft.update({ operationKey: operationKey.current })
    data.set('operationKey', operationKey.current)
    let res: BookingResult
    try { res = await createBooking(props.slug, data) }
    catch { setNotice(t(L.errorMsg)); return }
    finally { setPending(false) }
    if (res.status === 'created') { draft.discard(); setResult(res); setStep('confirmed') }
    else if (res.status === 'invalid') setNotice(t(L.invalidMsg))
    else if (res.status === 'trip_unavailable') setNotice(t(L.unavailableMsg))
    else if (res.status === 'offer_changed') setNotice(t(['Trip details changed. Reload this page to review the requirements and payment schedule before booking.', '行程资料已更新。请刷新本页，核对参加要求和付款安排后再预订。']))
    else if (res.status === 'already_booked') setNotice(t(['There is already a reservation for this email. Contact Okim Dive for help.', '此邮箱已有预订，如需帮助请联系 Okim Dive。']))
    else if (res.status === 'trip_full') setNotice(t(L.fullMsg))
    else if (res.status === 'unauthenticated') { draft.discard(); setLoginNotice(t(L.unauthMsg)); setStep('email') }
    else setNotice(t(L.errorMsg))
  }

  // Saving can refresh this route as reserved or full (the final seat).
  // Keep the action result for this visit only. Fresh visits use server availability.
  if (!result && props.unavailable) return props.unavailable

  const requirements = tripRequirementLines(props.requirements, locale)
  const requirementNote = pick(locale, props.requirementsTextEn, props.requirementsTextZh)
  return (
    <div className={step === 'details' ? 'booking-shell checkout' : 'booking-shell'} data-locale-managed>
      <div className="booking-card">
        <h2 className="booking-title">{pick(locale, props.titleEn, props.titleZh)}</h2>
        {props.priceDisplay && <p className="booking-price">{props.priceDisplay}</p>}

        {((!props.authenticated && step === 'details') || step === 'email') && (
          <div className="checkout-access">
            <details className="checkout-login" open={step === 'email'}>
              <summary>{t(['My Okim sign-in', '登录我的 Okim'])}</summary>
              <form onSubmit={event => { event.preventDefault(); void sendLink(email) }}>
                <div className="form-group">
                  <label htmlFor="booking-email">{t(L.emailLabel)} *</label>
                  <input id="booking-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" />
                </div>
                {loginNotice && <p className="form-status form-status-error" role="alert" tabIndex={-1} ref={focusFormResult}>{loginNotice}</p>}
                <button type="submit" className="btn btn-secondary" disabled={pending}>{pending ? t(L.sending) : t(L.sendLink)}</button>
              </form>
            </details>
            <CheckoutInvitation slug={props.slug}/>
          </div>
        )}

        {step === 'sent' && (
          <div role="status">
            <h3 tabIndex={-1} ref={focusFormResult}>{t(L.sentTitle)}</h3>
            <p className="booking-intro">{t(L.sentIntro)} <strong>{email}</strong></p>
            <p className="booking-intro">{t(L.sentExpiry)}</p>
            {loginNotice && <p className="form-status form-status-error" role="alert">{loginNotice}</p>}
            <button type="button" className="btn btn-primary" disabled={pending || cooldown > 0} onClick={() => void sendLink(email)}>
              {cooldown > 0 ? `${t(L.resendWait)} ${cooldown}${t(L.seconds)}` : t(L.resend)}
            </button>
          </div>
        )}

        {step === 'sent' && !props.authenticated && <button className="gear-reset" type="button" onClick={() => setStep('details')}>
          {t(['Continue as a guest', '继续以访客身份预订'])}
        </button>}
        {(step === 'details' || (step === 'sent' && !props.authenticated)) && (
          <form className="checkout-form" hidden={step === 'sent'} key={saved ? 'resumed' : 'new'} onSubmit={submitDetails} onChange={event => draft.capture(event.currentTarget)}>
            <input type="hidden" name="acceptedOffer" value={props.acceptedOffer} />
            <input type="hidden" name="refund_version_id" value={props.refund.id} />
            <input type="hidden" name="terms_version_id" value={props.terms.id} />
            <input type="hidden" name="locale" defaultValue="en" />
            <div className="checkout-diver">
            <h3>{props.authenticated ? t(L.stepDetails) : t(['Guest details', '访客资料'])}</h3>
            <div className="checkout-fields">
            {props.authenticated ? <p className="booking-signed-in">{t(L.signedInAs)} <strong>{props.sessionEmail}</strong></p> :
              <div className="form-group">
                <input type="hidden" name="mode" value="guest" />
                <label htmlFor="guest-email">{t(['Your booking email', '你的预订邮箱'])} *</label>
                <input id="guest-email" type="email" name="guestEmail" required maxLength={254} defaultValue={saved?.guestEmail ?? email} autoComplete="email" />
              </div>}
            <div className="form-group">
              <label htmlFor="b-name">{t(L.nameLabel)} *</label>
              <input id="b-name" name="name" required defaultValue={saved?.name ?? props.customerName} placeholder={t(L.namePlaceholder)} autoComplete="name" />
            </div>
            <div className="form-group">
              <label htmlFor="b-whatsapp">{t(L.whatsappLabel)}</label>
              <input id="b-whatsapp" defaultValue={saved?.whatsapp ?? props.diverProfile?.phone} name="whatsapp" type="tel" placeholder={t(L.whatsappPlaceholder)} autoComplete="tel" />
            </div>
            <div className="form-group">
              <label htmlFor="b-dob">{t(L.dobLabel)} *</label>
              <input id="b-dob" name="dob" defaultValue={saved?.dob} type="date" required />
            </div>
            </div>
            <h3>{t(L.detailsTitle)}</h3>
            <p className="booking-intro">{t(L.detailsIntro)}</p>
            {(requirements.length > 0 || requirementNote) && <section className="form-group">
              <h4>{t(['Trip requirements', '参加要求'])}</h4>
              {requirements.length > 0 && <ul>{requirements.map(line => <li key={line}>{line}</li>)}</ul>}
              {requirementNote && <p>{requirementNote}</p>}
            </section>}
            <div className="checkout-fields">
            <CertificationFields prefix="booking" agency={saved?.cert_agency ?? props.diverProfile?.agency} level={saved?.cert_level ?? props.diverProfile?.level}
              agencyOther={saved?.agency_other ?? props.diverProfile?.agencyOther} levelOther={saved?.level_other ?? props.diverProfile?.levelOther} locale={locale}/>

            <div className="form-group">
              <label htmlFor="b-dives">{t(L.divesLabel)} *</label>
              <input id="b-dives" defaultValue={saved?.logged_dives ?? props.diverProfile?.dives} name="logged_dives" type="number" min={0} max={10000} required inputMode="numeric" placeholder={t(L.divesPlaceholder)} />
            </div>
            </div>
            {props.requirements.reqInsurance && <div className="form-group form-consent">
              <label><input type="checkbox" name="insurance" required /> {t(L.insuranceLabel)} *</label>
            </div>}
            {props.requirements.reqMedical && <div className="form-group form-consent">
              <label><input type="checkbox" name="medical" required /> {t(L.medicalLabel)} *</label>
            </div>}
            <h3>{t(['Emergency contact', '紧急联系人'])}</h3>
            <div className="checkout-fields">
            <div className="form-group">
              <label htmlFor="b-emergency-name">{t(L.emergencyNameLabel)} *</label>
              <input id="b-emergency-name" name="emergency_name" defaultValue={saved?.emergency_name} required placeholder={t(L.emergencyNamePlaceholder)} />
            </div>
            <div className="form-group">
              <label htmlFor="b-emergency-phone">{t(L.emergencyPhoneLabel)} *</label>
              <input id="b-emergency-phone" name="emergency_phone" defaultValue={saved?.emergency_phone} type="tel" required placeholder={t(L.emergencyPhonePlaceholder)} />
            </div>
            </div>
            <CheckoutEquipment profile={props.equipmentProfile} locale={locale} initial={draft.initial?.equipment}
              onChange={equipment => draft.update({ equipment })} />
            </div>
            <div className="checkout-review">
            <h3>{t(L.schedule)}</h3>
            <dl className="booking-summary"><TripPaymentRows stages={props.stages} currency={props.currency} today={props.today} locale={locale} /></dl>
            <BookingPolicy key={JSON.stringify([props.refund.id, props.terms.id])}
              refund={props.refund} terms={props.terms} locale={locale} />
            <div className="form-group form-consent">
              <label><input type="checkbox" name="accept_deposits" required /> {t(depositAcknowledgment)} *</label>
              <Link className="text-link" href="/refund-policy" target="_blank" rel="noreferrer">{t(L.refundHeading)}</Link>
            </div>
            {notice && <p className="form-status form-status-error" role="alert" tabIndex={-1} ref={focusFormResult}>{notice}</p>}
            <p className="my-disclaimer">{t(diverDeclaration)}</p>
            <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? t(L.submitting) : t(L.submitBooking)}</button>
            </div>
          </form>
        )}

        {step === 'confirmed' && result && (
          <div role="status">
            <h3 ref={focusFormResult} tabIndex={-1}>{t(L.doneTitle)}</h3>
            <p className="booking-intro">{t(L.doneIntro)}</p>
            <dl className="booking-summary">
              <div><dt>{t(L.bookingIdLabel)}</dt><dd className="booking-id">{result.bookingId}</dd></div>
              <TripPaymentRows stages={result.stages} currency={result.currency} today={props.today} locale={locale} />
            </dl>
            {result.acknowledgment !== 'provider_accepted' && <p role="status" className="booking-intro">{
              result.acknowledgment === 'suppressed' ? t(['Email is turned off in this preview.', '此预览已关闭邮件发送。']) :
              result.acknowledgment === 'failed' ? t(['The booking email could not be sent. Your booking is saved. Contact Okim Dive if you need a copy.', '预订邮件发送失败。你的预订已保存，如需副本请联系 Okim Dive。']) :
              t(['Your booking is saved. Email delivery is unconfirmed. Contact Okim Dive if you need a copy.', '你的预订已保存，邮件发送情况尚未确认。如需副本请联系 Okim Dive。'])
            }</p>}
            {result.instructions && <>
              <h4>{t(L.payTitle)}</h4>
              <TransferInstructionsView instructions={result.instructions} locale={locale} />
              <ol className="booking-pay-steps">
                <li>{t(L.payStep1)}</li>
                <li>{t(L.payStep2)} <Link href="/contact" className="text-link">{t(L.contactLink)}</Link></li>
                <li>{props.authenticated ? t(L.payStep3) : t(['Iris will forward your receipt after recording the payment.', 'Iris 登记收款后会将收据转发给你。'])}</li>
              </ol>
            </>}
            <details><summary>{t(L.refundHeading)} · {t(L.version)} {props.refund.version}</summary>
              <div className="booking-policy-body">{pick(locale, props.refund.bodyEn, props.refund.bodyZh)}</div>
            </details>
            <div className="booking-actions">
              {props.authenticated && <Link className="btn btn-primary" href="/myokim">{t(L.viewMyOkim)}</Link>}
              <Link className="text-link" href={`/trips/${props.slug}`}>{t(L.backToTrip)}</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
