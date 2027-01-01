'use client'

import { CreditWarning, PaymentEvidenceFields } from './payment-evidence-fields'
import type { EvidenceConflict } from '@/lib/payment-evidence'
import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { TiomanActivity } from '@/lib/tioman-portal-data'
import type { Locale } from '@/lib/use-locale'
import { previewTiomanReprice } from '@/lib/tioman-pricing'
import { parseMoneyMinor } from '@/lib/payment-schedule'
import { recordTiomanPayment } from '@/lib/tioman-payment-actions'
import PortalDialog from './portal-dialog'

const decimal = (minor: number) => (minor / 100).toFixed(2)
const money = (minor: number) => 'RM ' + decimal(minor)

export default function TiomanPaymentForm({
  activity,
  today,
  locale,
}: {
  activity: TiomanActivity
  today: string
  locale: Locale
}) {
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [match, setMatch] = useState<EvidenceConflict | null>(null)
  const [checked, setChecked] = useState(false)
  const [mailUnconfirmed, setMailUnconfirmed] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState('')
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [total, setTotal] = useState('')
  const [reconfirm, setReconfirm] = useState(false)
  const intent = useRef({ payload: '', key: '' })
  const alert = useRef<HTMLParagraphElement>(null)
  const people = activity.parties.flatMap((p) => p.participants)
  const currentReceipt = receipt && people.some(d => d.sources.some(s => s.receiptId === receipt))
  const payable = (d: (typeof people)[number]) =>
    d.outstandingMinor > 0 &&
    (['active', 'partial_delivered'].includes(d.deliveryState) ||
      (d.deliveryState === 'reschedule_required' && d.visits.some((v) => !v.deliveredAt && !v.cancelledAt)))
  const available = people.filter(payable)
  const allocations = available
    .filter((d) => amounts[d.id])
    .map((d) => ({ participantId: d.id, amount: amounts[d.id] }))
  let allocated = 0
  let valid = false
  try {
    allocated = allocations.reduce((sum, row) => sum + parseMoneyMinor(row.amount), 0)
    valid = allocated > 0 && allocated === parseMoneyMinor(total)
  } catch {
    /* Ignore incomplete decimal input until a full amount is entered. */
  }
  const roster = activity.parties.flatMap((p) =>
    p.participants.map((d) => {
      const incoming = valid && amounts[d.id] ? parseMoneyMinor(amounts[d.id]) : 0
      const netReceivedMinor = d.netReceivedMinor + incoming
      const joining = !d.depositQualifiedAt && incoming > 0 && netReceivedMinor >= d.depositMinor
      return {
        ...d,
        feeMinor: d.baseFeeMinor,
        netReceivedMinor,
        joining,
        depositQualified: Boolean(d.depositQualifiedAt) || joining,
        active:
          ['active', 'reschedule_required'].includes(d.deliveryState) && (p.holdStatus !== 'released' || incoming > 0),
      }
    }),
  )
  const revised = roster.some((d) => d.joining)
    ? previewTiomanReprice(activity.courseTiersMinor, roster, { kind: 'join' })
    : []
  function begin() {
    const initial: Record<string, string> = {}
    if (available.length === 1) {
      const d = available[0]
      initial[d.id] = decimal(
        Math.min(d.outstandingMinor, Math.max(0, d.depositMinor - d.netReceivedMinor) || d.outstandingMinor),
      )
    }
    setAmounts(initial)
    setTotal(Object.values(initial)[0] || '')
    setError('')
    setReconfirm(false)
    setMatch(null)
    setChecked(false)
    intent.current = { payload: '', key: '' }
    setOpen(true)
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending || !valid || (match?.status === 'possible_duplicate' && !checked)) return
    const form = new FormData(e.currentTarget)
    form.set('documentLocale', locale)
    form.set('activityId', activity.id)
    form.set('expectedVersion', String(activity.version))
    form.set('allocations', JSON.stringify(allocations))
    const payload = JSON.stringify(Array.from(form.entries()))
    if (intent.current.payload !== payload) intent.current = { payload, key: crypto.randomUUID() }
    form.set('mutationKey', intent.current.key)
    setError('')
    setPending(true)
    try {
      const result = await recordTiomanPayment(form)
      if (result.status === 'saved') {
        setReceipt(result.receiptId)
        setMailUnconfirmed(Boolean(result.mailUnconfirmed))
        setOpen(false)
        router.refresh()
        return
      }
      setMatch(null)
      setChecked(false)
      if (result.status === 'possible_duplicate' || result.status === 'legacy_match' || result.status === 'already_recorded' || result.status === 'owner_required') {
        setMatch(result)
      } else if (result.status === 'reconfirm') {
        setReconfirm(true)
        setError(
          t(
            'Confirm the places with the shop and instructor before recording this transfer.',
            '请与潜店和教练重新确认名额，再登记这笔收款。',
          ),
        )
      } else if (result.status === 'stale') {
        router.refresh()
        setError(
          t(
            'The booking changed. Review the updated balances and confirm the transfer again.',
            '预订已更新。请核对最新余额后再次确认收款。',
          ),
        )
      } else if (result.status === 'conflict') {
        setError(
          t('The instructor is unavailable on these dates.', '教练在以下日期已有安排。') +
            ' ' +
            result.conflicts.map((c) => c.startDay + ' – ' + c.endDay).join(', '),
        )
      } else {
        setError(
          t(
            'Check the payer details, bank entry, reference and allocated amounts.',
            '请核对付款人资料、到账日期、转账编号及分配金额。',
          ),
        )
      }
    } catch {
      setError(
        t(
          'Payment status is unclear. Check the bank entry and receipts before retrying.',
          '暂时无法确认保存结果，请先核对银行记录和收据。',
        ),
      )
    } finally {
      setPending(false)
      requestAnimationFrame(() => alert.current?.focus())
    }
  }
  const title = t('Record payment', '登记收款')
  return (
    <>
      <div className="portal-trip-actions">
        {available.length > 0 && (
          <button className="btn btn-primary btn-compact" onClick={begin}>
            {title}
          </button>
        )}
        {currentReceipt && (
          <a className="btn btn-secondary btn-compact" href={'/receipt/' + encodeURIComponent(receipt)}>
            {t('View receipt', '查看收据')}
          </a>
        )}
        {currentReceipt && mailUnconfirmed && <p role="status" className="portal-warning">
          {t('Payment saved. Check receipt delivery in Money.', '收款已保存，请到财务查看收据发送状态。')}
        </p>}
      </div>
      <PortalDialog
        open={open}
        pending={pending}
        onClose={() => setOpen(false)}
        closeLabel={t('Close', '关闭')}
        title={title}
      >
        {open && (
          <form className="booking-form portal-form tioman-form" onSubmit={submit}
            onChange={e => { if (e.target.name !== 'distinctFrom') { setMatch(null); setChecked(false) } }}>
            <label>
              {t('Payer name', '付款人姓名')}
              <input name="payerName" required />
            </label>
            <label>
              {t('Payer email', '付款人邮箱')}
              <input type="email" name="payerEmail" />
            </label>
            <label>
              {t('Payer phone', '付款人电话')}
              <input type="tel" name="payerPhone" />
            </label>
            <label>
              {t('Bank date', '到账日期')}
              <input type="date" name="bankDate" defaultValue={today} max={today} required />
            </label>
            <label>
              {t('Transfer reference', '转账编号')}
              <input name="reference" required />
            </label>
            <label>
              {t('Transfer amount (MYR)', '转账金额（马币）')}
              <input
                name="total"
                type="number"
                step=".01"
                min=".01"
                required
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
            </label>
            <PaymentEvidenceFields locale={locale} pending={pending} />
            <fieldset className="tioman-diver span-2">
              <legend>{t('Allocate to divers (MYR)', '分配给潜水员（马币）')}</legend>
              {activity.parties.map((p) => (
                <div key={p.id}>
                  <strong>{p.organiserName}</strong>
                  {p.participants.filter(payable).map((d) => (
                    <div key={d.id}>
                      <label>
                        {d.name}
                        <input
                          type="number"
                          step=".01"
                          min=".01"
                          max={decimal(d.outstandingMinor)}
                          value={amounts[d.id] || ''}
                          onChange={(e) => setAmounts({ ...amounts, [d.id]: e.target.value })}
                        />
                      </label>
                      <p>
                        {t('Deposit', '订金')} {money(d.depositMinor)} · {t('Received', '已收')}{' '}
                        {money(d.netReceivedMinor)} · {t('Outstanding', '待收')} {money(d.outstandingMinor)}
                      </p>
                    </div>
                  ))}
                </div>
              ))}
            </fieldset>
            <p className="span-2" aria-live="polite">
              {t('Allocated', '已分配')} {money(allocated)}
            </p>
            {revised.some((r) => r.beforeFeeMinor !== r.afterFeeMinor) && (
              <section className="span-2" aria-live="polite">
                <h3>{t('Revised fees', '调整后费用')}</h3>
                <ul>
                  {revised.map((r) => (
                    <li key={r.participantId}>
                      <strong>{people.find((d) => d.id === r.participantId)?.name}</strong> · {money(r.beforeFeeMinor)}{' '}
                      → {money(r.afterFeeMinor)}
                      <div>
                        {t('Received after this transfer', '本次转账后实收')} {money(r.netReceivedMinor)} ·{' '}
                        {t('Outstanding', '待收')} {money(r.outstandingMinor)}
                        {r.refundDueMinor > 0 && ' · ' + t('Refund due', '应退') + ' ' + money(r.refundDueMinor)}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {reconfirm && (
              <label className="portal-consent span-2">
                <input name="shopReconfirmed" type="checkbox" required />
                {t('I reconfirmed these places with the shop and instructor.', '我已与潜店和教练重新确认这些名额。')}
              </label>
            )}
            {match && <CreditWarning locale={locale} conflict={match} pending={pending} checked={checked} onCheck={setChecked} />}
            {error && (
              <p className="portal-warning span-2" role="alert" tabIndex={-1} ref={alert}>
                {error}
              </p>
            )}
            <div className="portal-dialog-actions span-2">
              <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setOpen(false)}>
                {t('Cancel', '取消')}
              </button>
              <button className="btn btn-primary" disabled={pending || !valid || (match?.status === 'possible_duplicate' && !checked)}>
                {t('Save payment', '保存收款')}
              </button>
            </div>
          </form>
        )}
      </PortalDialog>
    </>
  )
}
