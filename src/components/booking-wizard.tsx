'use client'

import { CheckoutInvitation } from './registration-invitation'

// Guest or signed-in checkout (MVP-SPEC §5): declarations + policy
// acceptance → booking + invoice. Payment evidence is manual via WhatsApp
// (decision #20) — the confirmation explains the next step, no upload UI.
// Bilingual via useLocale (data-driven surface).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { validBookingDob, validEmergencyPhone } from '@/lib/booking-validation'
import BookingPolicy, { BookingPrivacy, type PolicyText } from './booking-policy'
import { depositAcknowledgment, diverDeclaration } from '@/lib/policy-kinds'
import { tripRequirementLines, type TripRequirements } from '@/lib/trip-requirements'
import CertificationFields from './certification-fields'
import TripPaymentRows from './trip-payment-rows'
import { formatTravelDates, type BookingDeparture } from '@/lib/trip-display'
import type { StageInput } from '@/lib/payment-schedule'
import CheckoutEquipment from './checkout-equipment'
import { focusFormResult } from '@/lib/focus-form-result'
import { useHistoryDraft } from '@/lib/use-history-draft'
import { useLocale, pick } from '@/lib/use-locale'
import TransferInstructionsView from './transfer-instructions'
import { requestMagicLink, createBooking, resumeWaitlistInvite, setCustomerLocale, type BookingResult } from '@/lib/booking-actions'
import { validateWaitlistInvite } from '@/lib/trip-waitlist-actions'
import CustomerSetup from './customer-setup'

export type BookingWizardProps = {
  unavailable: React.ReactNode
  canUseWaitlist: boolean
  resumeWaitlist: boolean
  needsSetup: boolean
  slug: string
  reviewId: string
  departure: BookingDeparture | null
  stages: StageInput[]
  currency: string
  today: string
  requirements: TripRequirements
  requirementsTextEn: string | null
  requirementsTextZh: string | null
  acceptedOffer: string
  authenticated: boolean
  customerId: string | null
  customerName: string
  diverProfile?: { agency?:string; level?:string; agencyOther?:string; levelOther?:string; dives?:number; phone?:string }
  equipmentProfile?: unknown
  sessionEmail: string
  policies: { refund: PolicyText; terms: PolicyText; privacy: PolicyText } | null
}

const L = {
  stepDetails: ['Your details', '填写资料'],
  emailLabel: ['Email address', '电子邮件'],
  sendLink: ['Email me a sign-in link', '发送登录链接'],
  sending: ['Sending…', '发送中…'],
  sentTitle: ['Check your email', '请查收邮件'],
  sentIntro: ['If your email is eligible, look for a one-time link valid for 15 minutes. It takes you back to this trip.', '如果此邮箱可用于登录，请查收一次性链接。链接在 15 分钟内有效，打开后会回到此行程。'],
  sentHelp: ['No email? Check spam or open your invitation link to join.', '没收到？请查看垃圾邮件，或打开邀请链接注册。'],
  resend: ['Resend link', '重新发送'],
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
  fullMsg: ['This trip is full. Join the waitlist on the trip page.', '此行程已满。你可以在行程页登记候补。'],
  unauthMsg: ['Your sign-in changed or expired. Reload the page and check your account before booking.', '登录状态已更改或过期。请刷新页面并核对账号后再预订。'],
  doneTitle: ['Booking received', '预订已收到'],
  doneIntro: ['Your place is reserved. Okim Dive will confirm it after verifying the full first deposit.', '已为你保留名额。第一笔订金全部到账后，Okim Dive 会确认你的预订。'],
  bookingIdLabel: ['Booking reference', '预订编号'],
  schedule: ['Trip and payment details', '行程与付款安排'],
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

type Invitation = { token: string; expiresAt: string }
type Notice = readonly [string, string]

function watchFragment(change: () => void) {
  window.addEventListener('hashchange', change)
  return () => window.removeEventListener('hashchange', change)
}

// The fragment stays out of request URLs. Validate it by POST before
// showing the form, even if there are also places available to the public.
export default function BookingWizard(props: BookingWizardProps) {
  const locale = useLocale()
  const fragment = useSyncExternalStore(watchFragment, () => location.hash, () => '')
  const source = /^#waitlist(?:=|$)/.test(fragment) ? fragment : props.resumeWaitlist ? 'return' : ''
  const [checked, setChecked] = useState<{ source: string; invitation: Invitation | null }>()
  const { slug } = props
  useEffect(() => {
    if (!source) return
    let current = true
    async function check() {
      if (source === 'return') return resumeWaitlistInvite(slug)
      const token = source.slice('#waitlist='.length)
      const valid = await validateWaitlistInvite(slug, token)
      return valid && { token, ...valid }
    }
    void check().catch(() => null).then(invitation => {
      if (current) setChecked({ source, invitation })
    })
    return () => { current = false }
  }, [slug, source])
  if (source && (checked?.source !== source || !checked.invitation)) {
    const checking = checked?.source !== source
    return <div className="booking-shell" data-locale-managed><div className="booking-card">
      <p className="booking-intro waitlist-note" role="status">{checking
        ? pick(locale, 'Checking your waitlist link…', '正在核对候补链接…')
        : pick(locale, 'We couldn’t verify this link. Reopen the latest waitlist link from your instructor or check the trip for available places.',
          '无法验证此链接。请重新打开教练发来的最新候补链接，或到行程页查看剩余名额。')}</p>
      {!checking && <Link className="btn btn-primary" href={'/trips/' + slug}>{pick(locale, ...L.backToTrip)}</Link>}
    </div></div>
  }
  const invitation = source ? checked?.invitation : null
  return <Checkout {...props} invitation={invitation} />
}

function Checkout(props: BookingWizardProps & { invitation?: Invitation | null }) {
  // Decision #33: display follows the browsing language; toggling while
  // signed in persists the customer's stored locale (used for emails).
  const locale = useLocale(
    undefined,
    props.authenticated ? (next) => void setCustomerLocale(next) : undefined,
  )
  const t = (pair: readonly [string, string]) => pick(locale, pair[0], pair[1])
  const [step, setStep] = useState<'email' | 'sent' | 'details' | 'confirmed'>('details')
  const router = useRouter()
  const tripHeading = useRef<HTMLHeadingElement>(null)
  const operationKey = useRef('')
  const [identityRevision, resetChoices] = useState(0)
  const [stale, setStale] = useState<{ kind: 'offer' | 'policies'; reviewId: string } | null>(null)
  const [invalidDob, setInvalidDob] = useState(false)
  const [invalidPhone, setInvalidPhone] = useState(false)
  const { policies, invitation } = props
  const versions = policies && JSON.stringify([policies.refund.id, policies.terms.id, policies.privacy.id])
  // The server may have restored the same offer by the time the refresh arrives.
  // Reset choices both on rejection and when the fresh review replaces it.
  const awaitingRefresh = stale?.reviewId === props.reviewId
  const consentKey = JSON.stringify([props.acceptedOffer, versions, identityRevision, locale, stale?.reviewId, awaitingRefresh])

  // A document restored from the browser's back/forward cache keeps its DOM and React state.
  useEffect(() => {
    function onShow(event: PageTransitionEvent) {
      if (event.persisted) resetChoices(previous => previous + 1)
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])
  // Returning from an invitation should land on member sign-in, with guest checkout still available.
  useEffect(() => {
    if (window.location.hash !== '#booking-email') return
    const field = document.getElementById('booking-email')
    const disclosure = field?.closest('details')
    if (field && disclosure) {
      disclosure.open = true
      field.focus({ preventScroll: true })
      field.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  }, [])
  const [loginNotice, setLoginNotice] = useState<Notice | null>(null)
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const [result, setResult] = useState<(Extract<BookingResult, { status: 'created' }> & { refund: PolicyText }) | null>(null)

  const draft = useHistoryDraft(JSON.stringify(['booking', props.slug, props.authenticated, props.customerId, props.sessionEmail]), [
    'guestEmail', 'name', 'whatsapp', 'cert_agency', 'cert_level', 'agency_other', 'level_other',
    'logged_dives', 'emergency_name', 'emergency_phone', 'dob',
  ], saved => {
    operationKey.current = saved.operationKey ?? ''
    setStep('details')
  }, policies !== null)
  const saved = draft.initial?.fields

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => setCooldown((c) => c - 1), 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  const sendLink = async (target: string) => {
    setPending(true)
    setLoginNotice(null)
    const res = await requestMagicLink(target, props.slug, invitation?.token).catch(() => ({status: 'error' as const}))
    setPending(false)
    if (res.status === 'sent') { setStep('sent'); setCooldown(60) }
    else setLoginNotice(L.errorMsg)
  }

  const submitDetails = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (!policies || awaitingRefresh) return
    const data = new FormData(form)
    const dobValid = validBookingDob(data.get('dob'))
    const phoneValid = validEmergencyPhone(data.get('emergency_phone'))
    setInvalidDob(!dobValid)
    setInvalidPhone(!phoneValid)
    if (!dobValid || !phoneValid) {
      focusFormResult(form.elements.namedItem(!dobValid ? 'dob' : 'emergency_phone') as HTMLInputElement)
      return
    }
    setPending(true)
    setNotice(null)
    if (props.customerId) data.set('expectedCustomerId', props.customerId)
    operationKey.current ||= crypto.randomUUID()
    draft.capture(form)
    draft.update({ operationKey: operationKey.current })
    data.set('operationKey', operationKey.current)
    if (invitation) data.set('waitlistToken', invitation.token)
    let res: BookingResult
    try { res = await createBooking(props.slug, data) }
    catch { setNotice(L.errorMsg); return }
    finally { setPending(false) }
    if (res.status === 'created') { draft.discard(); setResult({ ...res, refund: policies.refund }); setStep('confirmed') }
    else if (res.status === 'policy_changed' || res.status === 'offer_changed') {
      setStale({ kind: res.status === 'policy_changed' ? 'policies' : 'offer', reviewId: props.reviewId })
      router.refresh()
    }
    else if (res.status === 'invalid') setNotice(L.invalidMsg)
    else if (res.status === 'waitlist_invalid') setNotice([
      'Use the email you joined the waitlist with. If it matches, check the latest link with your instructor.',
      '请使用登记候补时的邮箱。如果邮箱无误，请向教练确认最新链接。',
    ])
    else if (res.status === 'trip_unavailable') setNotice(L.unavailableMsg)
    else if (res.status === 'already_booked') setNotice(['There is already a reservation for this email. Contact Okim Dive for help.', '此邮箱已有预订，如需帮助请联系 Okim Dive。'])
    else if (res.status === 'trip_full') setNotice(L.fullMsg)
    else if (res.status === 'unauthenticated') { draft.discard(); setLoginNotice(L.unauthMsg); setStep('email') }
    else setNotice(L.errorMsg)
  }

  // Saving can refresh this route as reserved or full (the final seat).
  // Keep the action result for this visit only. Fresh visits use server availability.
  if (!result && props.unavailable && !(invitation && props.canUseWaitlist)) return props.unavailable
  if (!result && props.needsSetup) return <CustomerSetup />
  const { departure, stages, currency } = result ?? props
  const title = departure && pick(locale, departure.titleEn, departure.titleZh)
  if (!result && !policies) return <div className="booking-shell" data-locale-managed>
    <div className="booking-card">
      <h2 className="booking-title">{title}</h2>
      <p className="booking-intro" role="alert" tabIndex={-1} ref={focusFormResult}>{t([
        'Booking policies are unavailable. Please try again later or contact Okim Dive.',
        '暂时无法查看预订政策，请稍后重试或联系 Okim Dive。',
      ])}</p>
      <div className="booking-actions">
        <button className="btn btn-primary" type="button" onClick={() => router.refresh()}>{t(['Try again', '重试'])}</button>
        <Link className="text-link" href="/contact">{t(['Contact Okim Dive', '联系 Okim Dive'])}</Link>
      </div>
    </div>
  </div>

  const requirements = tripRequirementLines(props.requirements, locale)
  const requirementNote = pick(locale, props.requirementsTextEn, props.requirementsTextZh)
  const price = stages.reduce((total, stage) => total + stage.amountMinor, 0) / 100
  const travelDates = departure && <div className="trip-dates-row">
    <dt>{t(['Travel dates', '行程日期'])}</dt>
    <dd>{formatTravelDates(departure, locale)}</dd>
  </div>
  return (
    <div className={step === 'details' ? 'booking-shell checkout' : 'booking-shell'} data-locale-managed>
      <div className="booking-card">
        {title && <h2 className="booking-title" ref={tripHeading} tabIndex={-1}>{title}</h2>}
        <p className="booking-price">{currency} {price.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
        {invitation && !result && <p className="booking-intro waitlist-note">
          {t(['Use your waitlist email and book before ', '请使用登记候补时的邮箱，在'])}
          <time dateTime={invitation.expiresAt}>{new Date(invitation.expiresAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-GB',
            { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })}</time>
          {t([' Malaysia time.', '（马来西亚时间）前完成预订。'])}
        </p>}

        {((!props.authenticated && step === 'details') || step === 'email') && (
          <div className="checkout-access">
            <p>{t(['Using points? Sign in before booking and ask your instructor before paying.', '想用积分？先登录再预订，付款前联系教练。'])}</p>
            <details className="checkout-login" open={step === 'email'}>
              <summary>{t(['My Okim sign-in', '登录我的 Okim'])}</summary>
              <form onSubmit={event => { event.preventDefault(); void sendLink(email) }}>
                <div className="form-group">
                  <label htmlFor="booking-email">{t(L.emailLabel)} *</label>
                  <input id="booking-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" />
                </div>
                {loginNotice && <p className="form-status form-status-error" role="alert" tabIndex={-1} ref={focusFormResult}>{t(loginNotice)}</p>}
                <button type="submit" className="btn btn-secondary" disabled={pending}>{pending ? t(L.sending) : t(L.sendLink)}</button>
              </form>
            </details>
            <CheckoutInvitation slug={props.slug}/>
          </div>
        )}

        {step === 'sent' && (
          <div role="status">
            <h3 tabIndex={-1} ref={focusFormResult}>{t(L.sentTitle)}</h3>
            <p className="booking-intro">{t(L.sentIntro)}</p>
            {invitation && <p className="booking-intro waitlist-note">{t([
              'Open it in this browser. If you use another browser, reopen your waitlist link there after signing in.',
              '请在此浏览器中打开登录链接。如果换了浏览器，请登录后再打开候补链接。',
            ])}</p>}
            <p className="booking-intro">{t(L.sentHelp)}</p>
            {loginNotice && <p className="form-status form-status-error" role="alert">{t(loginNotice)}</p>}
            <button type="button" className="btn btn-primary" disabled={pending || cooldown > 0} onClick={() => void sendLink(email)}>
              {cooldown > 0 ? t([`Resend available in ${cooldown}s`, `${cooldown} 秒后可重新发送`]) : t(L.resend)}
            </button>
          </div>
        )}

        {step === 'sent' && !props.authenticated && <button className="gear-reset" type="button" onClick={() => setStep('details')}>
          {t(['Continue as a guest', '继续以访客身份预订'])}
        </button>}
        {policies && (step === 'details' || (step === 'sent' && !props.authenticated)) && (
          <form className="checkout-form" method="post" hidden={step === 'sent'} key={saved ? 'resumed' : 'new'} onSubmit={submitDetails} onChange={event => {
            const name = event.target instanceof HTMLInputElement ? event.target.name : ''
            if (name === 'guestEmail' || name === 'name') resetChoices(previous => previous + 1)
            draft.capture(event.currentTarget)
          }}>
            <input type="hidden" name="acceptedOffer" value={props.acceptedOffer} />
            <input type="hidden" name="refund_version_id" value={policies.refund.id} />
            <input type="hidden" name="terms_version_id" value={policies.terms.id} />
            <input type="hidden" name="privacy_version_id" value={policies.privacy.id} />
            <input type="hidden" name="locale" value={locale} />
            <div className="checkout-diver">
            <div className="checkout-details-head">
              <h3>{props.authenticated ? t(L.stepDetails) : t(['Guest details', '访客资料'])}</h3>
              <BookingPrivacy key={policies.privacy.id} privacy={policies.privacy} locale={locale} />
            </div>
            <div className="checkout-fields">
            {props.authenticated ? <p className="booking-signed-in">{t(L.signedInAs)} <strong>{props.sessionEmail}</strong></p> :
              <div className="form-group">
                <input type="hidden" name="mode" value="guest" />
                <label htmlFor="guest-email">{t(['Your booking email', '你的预订邮箱'])} *</label>
                <input id="guest-email" type="email" name="guestEmail" required maxLength={254} defaultValue={saved?.guestEmail} autoComplete="email" />
              </div>}
            <div className="form-group">
              <label htmlFor="b-name">{t(L.nameLabel)} *</label>
              <input id="b-name" name="name" maxLength={200} required defaultValue={saved?.name ?? props.customerName} placeholder={t(L.namePlaceholder)} autoComplete="name" />
            </div>
            <div className="form-group">
              <label htmlFor="b-whatsapp">{t(L.whatsappLabel)}</label>
              <input id="b-whatsapp" defaultValue={saved?.whatsapp ?? props.diverProfile?.phone} name="whatsapp" maxLength={40} type="tel" placeholder={t(L.whatsappPlaceholder)} autoComplete="tel" />
            </div>
            <div className="form-group">
              <label htmlFor="b-dob">{t(L.dobLabel)} *</label>
              <input id="b-dob" name="dob" defaultValue={saved?.dob} type="date" required
                aria-invalid={invalidDob} aria-describedby={invalidDob ? 'dob-error' : undefined}
                onInvalid={() => setInvalidDob(true)} onChange={() => setInvalidDob(false)} />
              {invalidDob && <span id="dob-error" className="checkout-error" role="alert">
                {t(['Enter a valid date of birth no later than today.', '请填写有效的出生日期，不能晚于今天。'])}
              </span>}
            </div>
            </div>
            <div key={'privacy' + consentKey} className="form-group form-consent policy-consent">
              <label><input type="checkbox" name="accept_privacy" required autoComplete="off" />
                {t(['I agree to Okim Dive using these details for my booking as described in the privacy policy.',
                  '我同意 Okim Dive 按隐私政策使用这些资料来处理我的预订。'])} *
              </label>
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
              <label><input type="checkbox" key={consentKey} name="insurance" autoComplete="off" required /> {t(L.insuranceLabel)} *</label>
            </div>}
            {props.requirements.reqMedical && <div className="form-group form-consent">
              <label><input type="checkbox" key={consentKey} name="medical" autoComplete="off" required /> {t(L.medicalLabel)} *</label>
            </div>}
            <h3>{t(['Emergency contact', '紧急联系人'])}</h3>
            <div className="checkout-fields">
            <div className="form-group">
              <label htmlFor="b-emergency-name">{t(L.emergencyNameLabel)} *</label>
              <input id="b-emergency-name" name="emergency_name" maxLength={200} defaultValue={saved?.emergency_name} required placeholder={t(L.emergencyNamePlaceholder)} />
            </div>
            <div className="form-group">
              <label htmlFor="b-emergency-phone">{t(L.emergencyPhoneLabel)} *</label>
              <input id="b-emergency-phone" name="emergency_phone" defaultValue={saved?.emergency_phone} type="tel" required placeholder={t(L.emergencyPhonePlaceholder)}
                aria-invalid={invalidPhone} aria-describedby={invalidPhone ? 'phone-error' : undefined}
                onInvalid={() => setInvalidPhone(true)} onChange={() => setInvalidPhone(false)} />
              {invalidPhone && <span id="phone-error" className="checkout-error" role="alert">
                {t(['Enter a phone number with 7 to 15 digits. Use + only before the country code.',
                  '请输入 7 至 15 位数字的电话号码。加号只能放在国家区号前。'])}
              </span>}
            </div>
            </div>
            <CheckoutEquipment profile={props.equipmentProfile} locale={locale} initial={draft.initial?.equipment}
              onChange={equipment => draft.update({ equipment })} />
            </div>
            <div className="checkout-review">
            {stale && !notice && <p key={stale.reviewId} className="form-status form-status-error" role="alert" tabIndex={-1} ref={focusFormResult}>
              {stale.kind === 'offer'
                ? t(['Trip details changed. Check the dates, requirements and payments before confirming again.',
                  '行程已更新。请核对日期、参加要求和付款安排，再重新确认。'])
                : t(['Booking policies changed. Please review the latest documents and confirm your choices again.',
                  '预订政策已更新，请查看最新文件并重新确认各项选择。'])}
              {awaitingRefresh ? <button type="button" className="gear-reset" onClick={() => router.refresh()}>
                {t(['Try again', '重试'])}
              </button> : stale.kind === 'offer' && <button type="button" className="gear-reset" onClick={() => focusFormResult(tripHeading.current)}>
                {t(['Review from the start', '从头核对'])}
              </button>}
            </p>}
            <h3>{t(L.schedule)}</h3>
            <dl className="booking-summary">
              {travelDates}
              <TripPaymentRows stages={props.stages} currency={props.currency} today={props.today} locale={locale} />
            </dl>
            <BookingPolicy key={consentKey} refund={policies.refund} terms={policies.terms} locale={locale} />
            <div key={'deposit' + consentKey} className="form-group form-consent">
              <label><input type="checkbox" name="accept_deposits" required autoComplete="off" /> {t(depositAcknowledgment)} *</label>
              <Link className="text-link" href="/refund-policy" target="_blank" rel="noreferrer">{t(L.refundHeading)}</Link>
            </div>
            {notice && <p className="form-status form-status-error" role="alert" tabIndex={-1} ref={focusFormResult}>{t(notice)}</p>}
            <p className="my-disclaimer">{t(diverDeclaration)}</p>
            <button type="submit" className="btn btn-primary" disabled={pending || awaitingRefresh}>{pending ? t(L.submitting) : t(L.submitBooking)}</button>
            </div>
          </form>
        )}

        {step === 'confirmed' && result && (
          <div role="status">
            <h3 ref={focusFormResult} tabIndex={-1}>{t(L.doneTitle)}</h3>
            <p className="booking-intro">{t(L.doneIntro)}</p>
            <dl className="booking-summary">
              <div><dt>{t(L.bookingIdLabel)}</dt><dd className="booking-id">{result.bookingId}</dd></div>
              {travelDates}
              <TripPaymentRows stages={result.stages} currency={result.currency} today={props.today} locale={locale} />
            </dl>
            {result.acknowledgment !== 'provider_accepted' && <p role="status" className="booking-intro">{
              result.acknowledgment === 'suppressed' ? t(['Email is turned off in this preview.', '此预览已关闭邮件发送。']) :
              result.acknowledgment === 'failed' ? t(['The booking email could not be sent. Your booking is saved. Contact Okim Dive if you need a copy.', '预订邮件发送失败。你的预订已保存，如需副本请联系 Okim Dive。']) :
              t(['Your booking is saved. Email delivery is unconfirmed. Contact Okim Dive if you need a copy.', '你的预订已保存，邮件发送情况尚未确认。如需副本请联系 Okim Dive。'])
            }</p>}
            {!props.authenticated && <p className="booking-intro">{t([
              'Want to use points? Ask your instructor before paying. Keep this reference and don’t rebook.',
              '想用积分？请在付款前联系教练，保留此预订编号，无需重新预订。',
            ])}</p>}
            {result.instructions && <>
              <h4>{t(L.payTitle)}</h4>
              <TransferInstructionsView instructions={result.instructions} locale={locale} />
              <ol className="booking-pay-steps">
                <li>{t(L.payStep1)}</li>
                <li>{t(L.payStep2)} <Link href="/contact" className="text-link">{t(L.contactLink)}</Link></li>
                <li>{props.authenticated ? t(L.payStep3) : t(['Iris will forward your receipt after recording the payment.', 'Iris 登记收款后会将收据转发给你。'])}</li>
              </ol>
            </>}
            <details><summary>{t(L.refundHeading)} · {t(L.version)} {result.refund.version}</summary>
              <div className="booking-policy-body">{pick(locale, result.refund.bodyEn, result.refund.bodyZh)}</div>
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
