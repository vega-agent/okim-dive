'use client'

import { mailGuidance, canSendMail } from './mail-guidance'
import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { correctTiomanRewardEmail, flagTiomanCertification, resendTiomanClaimInvitation } from '@/lib/tioman-reward-actions'
import type { TiomanParty } from '@/lib/tioman-portal-data'
import type { Locale } from '@/lib/use-locale'

export default function TiomanRewardStatus({
  diver,
  activityId,
  version,
  locale,
}: {
  diver: TiomanParty['participants'][number]
  activityId: string
  version: number
  locale: Locale
}) {
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const details = useRef<HTMLDetailsElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sendNotice, setSendNotice] = useState('')
  const reward = diver.reward
  if (!reward) return null
  if (!reward.deadline) return <p>{t('Reward rule unavailable', '尚未设置积分规则')}</p>
  const invitation = reward.invitationStatus
  const canResend = !!invitation && canSendMail(invitation, true) && !!reward.invitationKey &&
    !reward.issuedTo && !!reward.points && !diver.verificationClosed && !!diver.email && !diver.duplicateDiverEmail
  const addressPaused = t('Email changes are paused while the invitation is sending. Reload to check its status.',
    '邀请发送期间暂时无法更改邮箱，请刷新查看发送状态。')
  const delivery = invitation && <p>{t('Points invitation', '积分领取邀请')} · {mailGuidance(invitation, t, canResend)}
    {reward.invitationRecipient && ' · ' + reward.invitationRecipient}</p>
  async function resend() {
    if (busy || !reward?.invitationKey) return
    setBusy(true)
    setSendNotice('')
    try {
      const result = await resendTiomanClaimInvitation(diver.id, reward.invitationKey)
      if (result === 'wait') setSendNotice(t('Please wait before sending again.', '请稍后再试。'))
      if (result === 'unavailable') setSendNotice(t('Review the current claim details before sending.', '请核对当前领取状态。'))
      router.refresh()
    } catch {
      setSendNotice(t('Could not confirm the send. Reload to check its status.', '未能确认发送结果，请刷新查看。'))
    } finally { setBusy(false) }
  }
  const pastDelivery = reward.invitationRecipient ? delivery : null
  if (reward.issuedTo)
    return (
      <><p>{t('Points awarded', '已发放积分')} · {reward.points}</p>{pastDelivery}</>
    )
  if (!reward.points) return <><p>{t('Net spend earns 0 points', '实付金额可获 0 积分')}</p>{pastDelivery}</>
  const deadline = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Kuala_Lumpur',
  }).format(new Date(reward.deadline))
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    form.set('activityId', activityId)
    form.set('participantId', diver.id)
    form.set('expectedVersion', String(version))
    setBusy(true)
    setError('')
    try {
      const result = await correctTiomanRewardEmail(form)
      if (result.status === 'saved') {
        if (details.current) details.current.open = false
      } else {
        setError(
          result.status === 'sending' ? addressPaused : result.status === 'invalid'
            ? t('Check the diver’s email address.', '请核对潜水员的邮箱。')
            : t('The record changed. Review the latest details.', '记录已更新，请核对最新资料。'),
        )
      }
      router.refresh()
    } catch {
      setError(
        t('Could not confirm the change. Reload to check the email.', '暂时无法确认更改，请刷新并核对邮箱。'),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <p>
        {diver.verificationClosed
          ? t('Verification deadline passed', '已过验证期限')
          : t('Pending verification', '待验证')}
        {' · '}
        {t('Verify by', '验证截止')} <time dateTime={new Date(reward.deadline).toISOString()}>{deadline}</time>{' '}
        {t('Malaysia time', '马来西亚时间')}
      </p>
      {delivery}
      {canResend && (
        <button type="button" className="btn btn-secondary btn-compact" disabled={busy} onClick={resend}>
          {reward.invitationRecipient ? t('Resend points invitation', '重发积分邀请') : t('Send points invitation', '发送积分邀请')}
        </button>
      )}
      {sendNotice && <p role="status">{sendNotice}</p>}
      {!diver.email && <p>{t('Diver email missing', '缺少潜水员邮箱')}</p>}
      {diver.duplicateDiverEmail && (
        <p>
          {t(
            'This email is shared by divers on this activity. Confirm their individual addresses.',
            '本次活动有多位潜水员使用同一邮箱，请核对各自的邮箱。',
          )}
        </p>
      )}
      {invitation === 'sending' ? <p role="status">{addressPaused}</p> : <details ref={details}>
        <summary>{t('Update diver email', '更新潜水员邮箱')}</summary>
        <form className="booking-form portal-form tioman-form" onSubmit={save}>
          <TiomanEmailCheck key={version} initial={diver.email} locale={locale} required />
          <button className="btn btn-secondary btn-compact" disabled={busy}>
            {t('Save email', '保存邮箱')}
          </button>
          {error && (
            <p className="portal-warning" role="alert">
              {error}
            </p>
          )}
        </form>
      </details>}
    </>
  )
}

export function TiomanEmailCheck({ initial, locale, required = false }: {
  initial: string | null; locale: Locale; required?: boolean
}) {
  const [email,setEmail] = useState(initial ?? '')
  const zh = locale === 'zh'
  const needsAddress = required || !!initial
  return <>
    <label className="span-2">
      {needsAddress ? (zh ? '潜水员邮箱' : 'Diver email') : (zh ? '潜水员邮箱（选填）' : 'Diver email (optional)')}
      <input name="participantEmail" type="email" maxLength={254} required={needsAddress}
        autoComplete="off" value={email} onChange={event=>setEmail(event.target.value)} />
    </label>
    {email.trim() && <label className="portal-consent span-2">
      <input key={email} type="checkbox" name="confirmedParticipantEmail" required value={email.trim()} />
      {zh ? '我已与潜水员本人核对这个邮箱。' : 'I confirmed this address directly with the diver.'}
    </label>}
  </>
}

export function CertificationReview({
  activityId,
  diver,
  locale,
}: {
  activityId: string
  diver: TiomanParty['participants'][number]
  locale: Locale
}) {
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  if (diver.certificationReview)
    return (
      <p>
        {t('Certification flagged for review', '证书待核查')} · {diver.certificationReview}
      </p>
    )
  async function flag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    form.set('participantId', diver.id)
    form.set('activityId', activityId)
    setPending(true)
    try {
      const result = await flagTiomanCertification(form)
      setError(result.status !== 'flagged')
      router.refresh()
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <details>
      <summary>{t('Report a certification error', '登记证书错误')}</summary>
      <form className="booking-form portal-form tioman-form" onSubmit={flag}>
        <label>
          {t('What needs review?', '需要核查什么？')}
          <input required maxLength={500} name="reason" />
        </label>
        <button className="btn btn-secondary btn-compact" disabled={pending}>
          {t('Flag for review', '标记待核查')}
        </button>
        {error && (
          <p role="alert">
            {t('Could not save the report. Check the reason and retry.', '未能保存，请核对原因后重试。')}
          </p>
        )}
      </form>
    </details>
  )
}
