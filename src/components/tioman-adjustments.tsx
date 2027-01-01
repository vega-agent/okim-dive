'use client'

import { useState, useRef, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { recordTiomanRefund, recordTiomanCancellation } from '@/lib/tioman-payment-actions'
import { previewTiomanCancellation } from '@/lib/tioman-cancellation'
import { previewTiomanReprice } from '@/lib/tioman-pricing'
import { parseMoneyMinor } from '@/lib/payment-schedule'
import type { TiomanActivity, TiomanParty } from '@/lib/tioman-portal-data'
import type { Locale } from '@/lib/use-locale'
import PortalDialog from './portal-dialog'

type Diver = TiomanParty['participants'][number]
type Cause =
  'no_show_reschedule' | 'diver_withdrawal' | 'supplier_cancelled' | 'partial_delivery' | 'interrupted_course'
const money = (minor: number) => 'RM ' + (minor / 100).toFixed(2)
function optionalAmount(raw: string) {
  try {
    return raw === '' ? undefined : parseMoneyMinor(raw)
  } catch {
    return undefined
  }
}

export default function TiomanAdjustments({
  activity,
  diver,
  today,
  locale,
}: {
  activity: TiomanActivity
  diver: Diver
  today: string
  locale: Locale
}) {
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const [mode, setMode] = useState<'refund' | 'cancel' | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [cause, setCause] = useState<Cause>('diver_withdrawal')
  const [resolution, setResolution] = useState<'refund' | 'reschedule'>('refund')
  const [rate, setRate] = useState<'keep' | 'tier'>('keep')
  const [retained, setRetained] = useState('')
  const [revised, setRevised] = useState('')
  const [sourceId, setSource] = useState('')
  const [amount, setAmount] = useState('')
  const intent = useRef({ payload: '', key: '' })
  const alert = useRef<HTMLParagraphElement>(null)
  const eligible = diver.sources.filter((s) => s.amountMinor > s.returnedMinor)
  const source = eligible.find((s) => s.id === sourceId)
  const completedCorrection = diver.attendanceState === 'completed'
  const refundLimit = completedCorrection ? diver.netReceivedMinor : diver.refundDueMinor
  const refundTitle = completedCorrection ? t('Record cash correction', '登记实收款更正') : t('Record refund', '登记退款')
  const limit = source ? Math.min(refundLimit, source.amountMinor - source.returnedMinor) : 0
  const cancellation = previewTiomanCancellation(
    { ...diver, kind: activity.kind },
    {
      cause,
      resolution,
      retainedDepositMinor: optionalAmount(retained),
      revisedValueMinor: optionalAmount(revised),
    },
  )
  const roster = activity.parties.flatMap((p) =>
    p.participants.map((d) => ({
      ...d,
      feeMinor: d.baseFeeMinor,
      depositQualified: Boolean(d.depositQualifiedAt),
      active: p.holdStatus !== 'released' && ['active', 'reschedule_required'].includes(d.deliveryState),
    })),
  )
  const withdrawal =
    cause === 'diver_withdrawal'
      ? previewTiomanReprice(activity.courseTiersMinor, roster, { kind: 'withdraw', participantId: diver.id, rate })
      : []
  function start(next: 'cancel' | 'refund') {
    setMode(next)
    setError('')
    setCause(diver.attendanceState === 'no_show' ? 'no_show_reschedule' : 'diver_withdrawal')
    setResolution(diver.attendanceState === 'no_show' ? 'reschedule' : 'refund')
    setRate('keep')
    setRetained('')
    setRevised('')
    setSource('')
    setAmount('')
    intent.current = { payload: '', key: '' }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const form = new FormData(e.currentTarget)
    if (mode === 'refund') form.set('documentLocale', locale)
    form.set('activityId', activity.id)
    form.set('participantId', diver.id)
    form.set('expectedVersion', String(activity.version))
    const payload = JSON.stringify(Array.from(form.entries()))
    if (intent.current.payload !== payload) intent.current = { payload, key: crypto.randomUUID() }
    form.set('mutationKey', intent.current.key)
    setPending(true)
    try {
      const result = mode === 'refund' ? await recordTiomanRefund(form) : await recordTiomanCancellation(form)
      if (result.status === 'saved') {
        setMode(null)
        router.refresh()
        return
      }
      if (result.status === 'stale') {
        router.refresh()
        setError(
          t(
            'The booking changed. Review the updated figures before confirming.',
            '预订已更新，请核对最新金额后再次确认。',
          ),
        )
      } else if (result.status === 'invalid' && result.field === 'alreadyDelivered') {
        router.refresh()
        setError(
          t(
            'Attendance is recorded. For an interrupted course, carry the payment forward to a return visit.',
            '已有出席记录。课程中断时，请保留已付款并安排返访。',
          ),
        )
      } else if (result.status === 'invalid' && result.field === 'deliveryState') {
        router.refresh()
        setError(
          t('Review the current delivery status and pending return visit.', '请核对当前活动状态及待安排的返访。'),
        )
      } else setError(t('Check the amounts, reason and agreed terms.', '请核对金额、原因及商定的条款。'))
    } catch {
      setError(
        t('Could not confirm the save. Retry with the same details.', '暂时无法确认保存结果，请用相同资料重试。'),
      )
    } finally {
      setPending(false)
      requestAnimationFrame(() => alert.current?.focus())
    }
  }
  const title = mode === 'refund' ? refundTitle : t('Change delivery', '更改活动安排')
  return (
    <>
      <div className="portal-trip-actions">
        {eligible.length > 0 && refundLimit > 0 && (
          <button type="button" className="btn btn-secondary btn-compact" onClick={() => start('refund')}>
            {refundTitle}
          </button>
        )}
        {['active', 'reschedule_required'].includes(diver.deliveryState) && diver.attendanceState !== 'completed' && (
          <button type="button" className="btn btn-secondary btn-compact" onClick={() => start('cancel')}>
            {t('Change delivery', '更改活动安排')}
          </button>
        )}
      </div>
      <PortalDialog
        open={!!mode}
        title={title}
        closeLabel={t('Close', '关闭')}
        pending={pending}
        onClose={() => setMode(null)}
      >
        {mode && (
          <form className="booking-form portal-form tioman-form" onSubmit={save}>
            <p className="span-2">
              <strong>{diver.name}</strong> · {t('Net received', '实收净额')} {money(diver.netReceivedMinor)}
            </p>
            {mode === 'refund' ? (
              <>
                <label className="span-2">
                  {t('Original transfer', '原转账')}
                  <select
                    name="allocationId"
                    required
                    value={sourceId}
                    onChange={(e) => {
                      setSource(e.target.value)
                      const row = eligible.find((s) => s.id === e.target.value)
                      setAmount(
                        row && diver.refundDueMinor > 0
                          ? (Math.min(diver.refundDueMinor, row.amountMinor - row.returnedMinor) / 100).toFixed(2)
                          : '',
                      )
                    }}
                  >
                    <option value="">{t('Select a transfer', '选择转账')}</option>
                    {eligible.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.payerName} · {s.bankDate} · {s.reference} · {money(s.amountMinor - s.returnedMinor)}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="span-2">
                  {t('Refund due', '应退')} {money(diver.refundDueMinor)}
                  {source &&
                    ' · ' +
                      t('Available from this transfer', '此转账可退') +
                      ' ' +
                      money(source.amountMinor - source.returnedMinor)}
                </p>
                <label>
                  {t('Amount returned (MYR)', '实际退款（马币）')}
                  <input
                    type="number"
                    name="amount"
                    min=".01"
                    step=".01"
                    max={(limit / 100).toFixed(2)}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                  />
                </label>
                {completedCorrection && (
                  <label className="portal-consent span-2">
                    <input type="checkbox" name="completedCorrection" required />
                    {t('I confirm the cash was returned. Any amount above the refund due reduces the agreed fee.',
                      '我确认款项已退还。超过应退款的部分将从商定费用中扣减。')}
                  </label>
                )}
                <label>
                  {t('Bank date', '到账日期')}
                  <input type="date" name="bankDate" min={source?.bankDate} max={today} defaultValue={today} required />
                </label>
              </>
            ) : (
              <>
                <label>
                  {t('Reason for change', '变更原因')}
                  <select
                    name="cause"
                    value={cause}
                    onChange={(e) => {
                      const next = e.target.value as Cause
                      setCause(next)
                      setResolution(next === 'interrupted_course' ? 'reschedule' : 'refund')
                    }}
                  >
                    {diver.attendanceState === 'no_show' ? (
                      <option value="no_show_reschedule">
                        {t('Agreed reschedule after missed attendance', '缺席后商定另约日期')}
                      </option>
                    ) : (
                      <>
                        <option value="diver_withdrawal">{t('Diver withdrew', '潜水员退出')}</option>
                        {!diver.hasAttended && (
                          <option value="supplier_cancelled">
                            {t('Supplier cancelled before delivery', '供应方在活动前取消')}
                          </option>
                        )}
                        {activity.kind === 'fun_dive' && (
                          <option value="partial_delivery">
                            {t('Only part of the dive package was delivered', '仅完成部分潜水安排')}
                          </option>
                        )}
                        {activity.kind !== 'fun_dive' && (
                          <option value="interrupted_course">{t('Course interrupted', '课程中断')}</option>
                        )}
                      </>
                    )}
                  </select>
                </label>
                <label>
                  {t('Agreed resolution', '商定处理方式')}
                  <select
                    name="resolution"
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as typeof resolution)}
                  >
                    {cause !== 'interrupted_course' && cause !== 'no_show_reschedule' && (
                      <option value="refund">{t('Revise charges and calculate refund', '调整费用并计算应退款')}</option>
                    )}
                    {cause !== 'diver_withdrawal' && (
                      <option value="reschedule">
                        {t('Carry payment forward to a later visit', '保留已付款并另约日期')}
                      </option>
                    )}
                  </select>
                </label>
                {cause === 'diver_withdrawal' && (
                  <>
                    {diver.depositQualifiedAt && activity.courseTiersMinor ? <label>
                      {t('Remaining group rate', '其余学员价格')}
                      <select name="rate" value={rate} onChange={(e) => setRate(e.target.value as typeof rate)}>
                        <option value="keep">{t('Keep the agreed rate', '保留原定价格')}</option>
                        <option value="tier">{t('Apply the smaller group rate', '按较少人数调整价格')}</option>
                      </select>
                    </label> : <input type="hidden" name="rate" value="keep" />}
                    {diver.originalDepositMinor !== diver.depositMinor && (
                      <label>
                        {t('Agreed deposit retained (MYR)', '商定保留订金（马币）')}
                        <input
                          name="retainedDeposit"
                          type="number"
                          min="0"
                          max={(diver.netReceivedMinor / 100).toFixed(2)}
                          step=".01"
                          required
                          value={retained}
                          onChange={(e) => setRetained(e.target.value)}
                        />
                        <small>
                          {t('Original deposit', '原订金')} {money(diver.originalDepositMinor)} ·{' '}
                          {t('Revised deposit', '调整后订金')} {money(diver.depositMinor)}
                        </small>
                      </label>
                    )}
                  </>
                )}
                {cause === 'partial_delivery' && resolution === 'refund' && (
                  <label>
                    {t('Agreed value delivered (MYR)', '商定已完成部分价值（马币）')}
                    <input
                      name="revisedValue"
                      type="number"
                      min="0"
                      step=".01"
                      required
                      value={revised}
                      onChange={(e) => setRevised(e.target.value)}
                    />
                  </label>
                )}
                {!('field' in cancellation) && (
                  <div className="span-2" aria-live="polite">
                    <p>
                      {t('Amount retained', '保留金额')} {money(cancellation.retainedMinor)} ·{' '}
                      {t('Charges waived', '免收费用')} {money(cancellation.waivedMinor)} · {t('Refund due', '应退')}{' '}
                      {money(cancellation.refundDueMinor)}
                    </p>
                  </div>
                )}
                {withdrawal.length > 0 && (
                  <ul className="span-2">
                    {withdrawal.map((r) => (
                      <li key={r.participantId}>
                        {roster.find((d) => d.id === r.participantId)?.name} · {money(r.beforeFeeMinor)} →{' '}
                        {money(r.afterFeeMinor)} · {t('Outstanding', '待收')} {money(r.outstandingMinor)} ·{' '}
                        {t('Refund due', '应退')} {money(r.refundDueMinor)}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            <label className="span-2">
              {t('Reason or agreed details', '原因或商定详情')}
              <input name="reason" required maxLength={500} />
            </label>
            {error && (
              <p className="portal-warning span-2" role="alert" ref={alert} tabIndex={-1}>
                {error}
              </p>
            )}
            <div className="portal-dialog-actions span-2">
              <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setMode(null)}>
                {t('Cancel', '取消')}
              </button>
              <button className="btn btn-primary" disabled={pending || (mode === 'cancel' && 'field' in cancellation)}>
                {mode === 'refund' ? t('Save refund', '保存退款') : t('Confirm change', '确认更改')}
              </button>
            </div>
          </form>
        )}
      </PortalDialog>
    </>
  )
}
