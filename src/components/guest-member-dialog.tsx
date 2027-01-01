'use client'

import { useEffect, useRef, useState } from 'react'
import { linkGuestMember, previewGuestMember } from '@/lib/guest-member-recovery'
import { formatTravelDates } from '@/lib/trip-display'
import { pick, type Locale } from '@/lib/use-locale'

type Result = Awaited<ReturnType<typeof previewGuestMember>>
export type LinkGuest = { id: string; email: string; revision: number }

function bookingFields(guest: LinkGuest) {
  const form = new FormData()
  form.set('bookingId', guest.id)
  form.set('expectedGuestEmail', guest.email)
  form.set('expectedRevision', String(guest.revision))
  return form
}

export default function GuestMemberDialog({ guest, locale, onPending, onSaved }: {
  guest: LinkGuest
  locale: Locale
  onPending: (pending: boolean) => void
  onSaved: () => void
}) {
  const [result, setResult] = useState<Result>()
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const request = useRef<Promise<Result> | null>(null)
  const t = (en: string, zh: string) => pick(locale, en, zh)
  useEffect(() => {
    let current = true
    // Only mounted on an explicit instructor request. Ignore late replies after dismissal.
    request.current ??= previewGuestMember(bookingFields(guest)).catch(() => ({ status: 'unavailable' as const }))
    request.current.then(preview => { if (current) setResult(preview) })
    function restored(event: PageTransitionEvent) {
      if (!event.persisted) return
      current = false
      setConfirmed(false)
      setResult({ status: 'stale' })
    }
    window.addEventListener('pageshow', restored)
    return () => {
      current = false
      window.removeEventListener('pageshow', restored)
    }
  }, [guest])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (result?.status !== 'preview' || !confirmed || saving) return
    const dialog = event.currentTarget.closest('dialog')
    const form = bookingFields(guest)
    form.set('previewToken', result.previewToken)
    form.set('confirmedDirectly', 'on')
    setSaving(true)
    onPending(true)
    try {
      const saved = await linkGuestMember(form)
      if (saved.status === 'saved') {
        // Release the modal focus trap before the portal focuses the linked booking.
        dialog?.close()
        onSaved()
      } else setResult(saved)
    } catch {
      setResult({ status: 'unavailable' })
    } finally {
      setSaving(false)
      setConfirmed(false)
      onPending(false)
    }
  }

  const notices = {
    no_match: t('No single verified member matches. Check the guest email with the diver first.', '无法匹配唯一的已验证会员，请先与潜水员核对访客邮箱。'),
    name_required: t('Ask the diver to open My Okim → Profile and save their name. Then reopen Link member.',
      '请潜水员在「我的 Okim → 个人资料」中填写并保存称呼，再重新打开「关联会员」。'),
    conflict: t('There’s another reservation for this diver on the same trip. Check both bookings.', '此潜水员在同一行程另有预订，请核对两笔预订。'),
    stale: t('Details changed. Refresh the booking and check again with the diver.', '资料已更改，请刷新预订并再次与潜水员核对。'),
    forbidden: t('Instructor access is required. Sign in again or contact Iris.', '需要教练权限，请重新登录或联系 Iris。'),
    ineligible: t('This booking can’t be linked. Check the departure, booking status and payment history.', '此预订无法关联。请核对行程、预订状态和收款记录。'),
    invalid: t('Reopen the booking and confirm the request with the diver.', '请重新打开预订，与潜水员本人确认关联请求。'),
    unavailable: t('Couldn’t verify the link. Refresh the booking before trying again.', '暂时无法核实关联结果，请刷新预订后再试。'),
  }
  const departure = result?.status === 'preview' ? result.departure : null
  return <div className="member-link">
    <p>{t('Booking', '预订')} {guest.id}
      {departure && <> · {t(departure.titleEn, departure.titleZh)} · {formatTravelDates(departure, locale)}</>}
    </p>
    {!result ? <p role="status">{t('Checking for a verified account…', '正在核对已验证账户…')}</p> :
      result.status === 'preview' ? <form onSubmit={submit}>
        <dl>
          <div><dt>{t('Booked diver', '预订姓名')}</dt><dd>{result.guestName}</dd></div>
          <div><dt>{t('My Okim name', '会员常用名')}</dt><dd>{result.memberName}</dd></div>
          <div><dt>{t('Verified email', '已验证邮箱')}</dt><dd>{result.guestEmail}</dd></div>
        </dl>
        <p>{t('This account will see the booking, receipts and invoice. The place and reference stay the same. Apply eligible points separately before payment.',
          '此账户将可查看预订、收据和发票。名额和预订编号不变。如需抵扣积分，请在收款前另行操作。')}</p>
        <label className="portal-complete">
          <input type="checkbox" name="confirmedDirectly" required autoComplete="off" disabled={saving}
            checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
          {t('I confirmed the account and the request to link it directly with the diver.', '我已直接与潜水员本人核对账户，并确认本人同意关联此预订。')}
        </label>
        <div className="portal-dialog-actions">
          <button type="submit" className="btn btn-primary" disabled={!confirmed || saving}>
            {saving ? t('Linking…', '正在关联…') : t('Confirm link', '确认关联')}
          </button>
        </div>
      </form> : result.status !== 'saved' && <p role="alert" className="portal-warning" tabIndex={-1} ref={el => el?.focus()}>{notices[result.status]}</p>}
  </div>
}
