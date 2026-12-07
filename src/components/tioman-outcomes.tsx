'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { TiomanActivity, TiomanParty, TiomanPortalData } from '@/lib/tioman-portal-data'
import type { Locale } from '@/lib/use-locale'
import { recordTiomanOutcome } from '@/lib/tioman-payment-actions'
import TiomanRewardStatus, { CertificationReview } from './tioman-reward-status'
import PortalDialog from './portal-dialog'

type Outcome = 'complete' | 'no_show' | 'needs_return' | 'schedule_visit'
export default function TiomanOutcomes({
  activity,
  diver,
  today,
  instructors,
  locale,
}: {
  activity: TiomanActivity
  diver: TiomanParty['participants'][number]
  today: string
  instructors: TiomanPortalData['instructors']
  locale: Locale
}) {
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>('complete')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const intent = useRef({ key: '', payload: '' })
  const alert = useRef<HTMLParagraphElement>(null)
  const visit = diver.visits.find((v) => !v.cancelledAt && !v.deliveredAt)
  const ended = (visit?.endDay ?? activity.endDay) <= today
  const settled = !diver.outstandingMinor && !diver.refundDueMinor
  const finished = Boolean(diver.completedAt) || diver.attendanceState === 'no_show'
  const later = diver.attendanceState === 'needs_return' || diver.deliveryState === 'reschedule_required'
  const delegate = !instructors.find((i) => i.id === (visit?.instructorId ?? activity.instructorId))?.isIris
  const options: [Outcome, string][] = []
  if (!finished && !['withdrawn', 'supplier_cancelled'].includes(diver.deliveryState)) {
    if (ended && settled && (!later || visit)) options.push(['complete', t('Completed', '已完成')])
    if (ended && (!later || visit)) {
      options.push(['no_show', t('Did not attend', '未出席')])
      if (settled && activity.kind !== 'fun_dive') options.push(['needs_return', t('Return lesson needed', '需要补课')])
    }
    if (later && !visit) options.push(['schedule_visit', t('Schedule return visit', '安排返访')])
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const form = new FormData(e.currentTarget)
    if (form.get('outcome') === 'complete') form.set('documentLocale', locale)
    form.set('activityId', activity.id)
    form.set('participantId', diver.id)
    form.set('expectedVersion', String(activity.version))
    const payload = JSON.stringify(Array.from(form.entries()))
    if (intent.current.payload !== payload) intent.current = { payload, key: crypto.randomUUID() }
    form.set('mutationKey', intent.current.key)
    setPending(true)
    try {
      const result = await recordTiomanOutcome(form)
      if (result.status === 'saved') {
        setOpen(false)
        router.refresh()
        return
      }
      if (result.status === 'stale') {
        router.refresh()
        setError(
          t(
            'The booking changed. Review the latest arrangements and confirm again.',
            '预订已更新，请核对最新安排后重新确认。',
          ),
        )
      } else if (result.status === 'conflict')
        setError(t('This instructor already has a commitment on those dates.', '该教练在这些日期已有其他安排。'))
      else
        setError(
          t('Check attendance, dates, payment and instructor confirmation.', '请核对出席情况、日期、付款及教练确认。'),
        )
    } catch {
      setError(
        t('Could not confirm the save. Retry with the same details.', '暂时无法确认保存结果，请用相同资料重试。'),
      )
    } finally {
      setPending(false)
      requestAnimationFrame(() => alert.current?.focus())
    }
  }
  const title = t('Record outcome', '登记活动结果')
  const money = (minor: number) => <span className="tioman-money">RM {(minor / 100).toFixed(2)}</span>
  return (
    <>
      {diver.visits.map((v) => (
        <p key={v.id}>
          {t('Return visit', '返访')} · {v.startDay} – {v.endDay} · {v.shop} ·{' '}
          {instructors.find((i) => i.id === v.instructorId)?.name} · {money(v.chargeMinor)}
          {v.deliveredAt && ' · ' + t('Delivered', '已完成')}
          {v.cancelledAt && ' · ' + t('Cancelled', '已取消')}
        </p>
      ))}
      {diver.visitChargesMinor > 0 && (
        <p>
          {t('Activity fee', '活动费用')} {money(diver.priceMinor)} · {t('Return visit charges', '返访费用')}{' '}
          {money(diver.visitChargesMinor)}
          {diver.revisedValueMinor !== null && <> · {t('Revised total', '调整后总额')} {money(diver.feeMinor)}</>}
        </p>
      )}
      {diver.outstandingMinor > 0 && (
        <p>
          {t('Full payment due before start', '开始前须付清')} · {visit?.startDay ?? activity.startDay}
        </p>
      )}
      {diver.attendanceState === 'completed' && diver.completedAt && (
        <p>
          {t('Completed', '已完成')} ·{' '}
          {new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'Asia/Kuala_Lumpur',
          }).format(new Date(diver.completedAt))}
        </p>
      )}
      {activity.kind !== 'fun_dive' && diver.completedAt && <CertificationReview activityId={activity.id} diver={diver} locale={locale} />}
      <TiomanRewardStatus diver={diver} activityId={activity.id} version={activity.version} locale={locale} />
      {diver.attendanceState === 'no_show' && <p>{t('Did not attend', '未出席')}</p>}
      {diver.attendanceState === 'needs_return' && <p>{t('Return needed', '需要补课')}</p>}
      {options.length > 0 && (
        <button
          className="btn btn-secondary btn-compact"
          onClick={() => {
            setOutcome(options[0][0])
            setError('')
            intent.current = { key: '', payload: '' }
            setOpen(true)
          }}
        >
          {title}
        </button>
      )}
      <PortalDialog
        open={open}
        pending={pending}
        title={title}
        closeLabel={t('Close', '关闭')}
        onClose={() => setOpen(false)}
      >
        {open && (
          <form className="booking-form portal-form tioman-form" onSubmit={save}>
            <strong className="span-2">{diver.name}</strong>
            <label className="span-2">
              {t('Individual outcome', '个人活动结果')}
              <select name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
                {options.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {outcome === 'schedule_visit' ? (
              <>
                <label>
                  {t('Start date', '开始日期')}
                  <input name="startDay" type="date" required />
                </label>
                <label>
                  {t('End date', '结束日期')}
                  <input name="endDay" type="date" required />
                </label>
                <label>
                  {t('Instructor', '教练')}
                  <select name="instructorId" defaultValue={activity.instructorId}>
                    {instructors.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Dive shop', '潜店')}
                  <input name="shop" defaultValue={activity.shop} required />
                </label>
                <label>
                  {t('Agreed extra charge (MYR)', '商定额外费用（马币）')}
                  <input
                    type="number"
                    name="charge"
                    min={diver.freeReplacementDue ? '0' : '.01'}
                    step=".01"
                    defaultValue={diver.freeReplacementDue ? '0' : ''}
                    readOnly={diver.freeReplacementDue}
                    required
                  />
                </label>
                <label className="portal-consent span-2">
                  <input type="checkbox" name="instructorConfirmed" required />
                  {t('The instructor confirmed these dates.', '教练已确认这些日期。')}
                </label>
                <label className="portal-consent span-2">
                  <input type="checkbox" name="shopConfirmed" required />
                  {t('The shop confirmed this visit.', '潜店已确认此次返访。')}
                </label>
              </>
            ) : (
              <>
                {outcome === 'complete' && (
                  <label className="span-2">
                    {t('Diver email (optional)', '潜水员邮箱（选填）')}
                    <input name="participantEmail" type="email" maxLength={254} defaultValue={diver.email ?? ''} />
                  </label>
                )}
                {outcome !== 'no_show' && (
                  <label className="portal-consent span-2">
                    <input type="checkbox" name="attendanceConfirmed" required />
                    {t('I confirm this diver attended.', '我确认这位潜水员已出席。')}
                  </label>
                )}
                {delegate && (
                  <label className="portal-consent span-2">
                    <input type="checkbox" name="reportConfirmed" required />
                    {t('I verified the assigned instructor’s report.', '我已核实授课教练的报告。')}
                  </label>
                )}
                {visit && outcome !== 'no_show' && (
                  <label className="portal-consent span-2">
                    <input type="checkbox" name="visitDelivered" required />
                    {t('This return visit was delivered.', '本次返访已完成。')}
                  </label>
                )}
              </>
            )}
            {error && (
              <p className="portal-warning span-2" role="alert" ref={alert} tabIndex={-1}>
                {error}
              </p>
            )}
            <div className="portal-dialog-actions span-2">
              <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setOpen(false)}>
                {t('Cancel', '取消')}
              </button>
              <button className="btn btn-primary" disabled={pending}>
                {t('Save outcome', '保存活动结果')}
              </button>
            </div>
          </form>
        )}
      </PortalDialog>
    </>
  )
}
