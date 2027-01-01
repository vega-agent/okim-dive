'use client'

import { mailGuidance } from './mail-guidance'
import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  previewCorrection,
  saveCorrection,
  type CorrectionError,
  type CorrectionPreview,
  type SavedCorrection,
} from '@/lib/payment-correction-actions'
import { linkPaymentEvidence } from '@/lib/payment-actions'
import type { Locale } from '@/lib/use-locale'
import { evidenceLabel, PaymentEvidenceFields } from './payment-evidence-fields'
import type { EvidenceHint } from '@/lib/payment-evidence'
import type { PortalData } from './portal-view'

export type CorrectionRecords = {
  linked: Record<string, EvidenceHint>
  history: {
    at: string
    reason: string
    withdrawn: { name: string; number: string; mail: string | null }[]
    currentIds: string[]
  }[]
}

type Props = {
  data: PortalData
  id: string
  link: boolean
  locale: Locale
  pending: boolean
  onPending: (value: boolean) => void
  statusLabel: (value: string) => string
}
type Copy = (en: string, zh: string) => string
const decimal = (minor: number) => (minor / 100).toFixed(2)
const url = (id: string) => '/receipt/' + encodeURIComponent(id)

function receipt(data: PortalData, id: string) {
  const p = data.receipts.find((r) => r.id === id && r.kind !== 'refund')
  const booking = data.manifest.find((b) => b.id === p?.bookingId)
  if (p && booking)
    return {
      flow: 'overseas' as const,
      id,
      name: booking.customerName,
      number: p.reference,
      date: p.paidOn,
      amount: p.amount,
      currency: p.currency,
      scope: booking.productId,
      booking,
      mail: booking.guestMail.find((m) => m.id === 'receipt:' + id)?.status,
    }
  const doc = data.tioman.documents.find((d) => d.kind === 'payment' && d.id === id)
  const activity =
    doc &&
    data.tioman.activities.find((a) =>
      a.parties.some((p) => p.participants.some((d) => d.sources.some((s) => s.receiptId === id))),
    )
  if (doc && activity)
    return {
      flow: 'tioman' as const,
      id,
      name: doc.name,
      number: doc.number,
      date: doc.date,
      amount: decimal(doc.totalMinor),
      currency: 'MYR',
      scope: activity.id,
      activity,
      mail: data.tioman.documentMail.find((m) => m.id === id)?.status,
    }
}

function hint(data: PortalData, id: string, t: Copy) {
  const ref = data.corrections?.linked[id]
  return ref ? evidenceLabel(ref, t) : null
}

function delivery(status: string | null | undefined, t: Copy) {
  return status ? mailGuidance(status, t) : t('Check forwarding email delivery', '请核实转发邮件的发送状态')
}

function ReceiptResult({ data, id, t, forward }: { data: PortalData; id: string; t: Copy; forward?: boolean }) {
  const r = receipt(data, id)
  return (
    <div>
      <a className="text-link" href={url(id)} target="_blank" rel="noreferrer">
        {r ? r.name + ' · ' + r.number + ' · ' + r.currency + '\u00a0' + r.amount : t('View receipt', '查看收据')}
      </a>
      <p>{forward || r?.mail ? delivery(r?.mail, t) : t('No forwarding email required', '无需转发邮件')}</p>
    </div>
  )
}

export function CorrectionHistory({ data, locale }: Pick<Props, 'data' | 'locale'>) {
  const t: Copy = (en, zh) => (locale === 'en' ? en : zh)
  return (
    <ul className="portal-list correction-history">
      {data.corrections?.history.map((row) => (
        <li key={row.withdrawn[0].number}>
          <time dateTime={row.at}>
            {new Date(row.at).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-GB', { timeZone: 'Asia/Kuala_Lumpur' })} MYT
          </time>
          <p>{row.reason}</p>
          {row.withdrawn.map((r) => (
            <p key={r.number}>
              {t('Withdrawn', '已撤回')} · {r.name} · {r.number}
              {r.mail && ' · ' + mailGuidance(r.mail, t, false)}
            </p>
          ))}
          <p>{t('Contact anyone who received a copy privately.', '如已分享原收据，请私下通知收件人。')}</p>
          {row.currentIds
            .filter((id) => receipt(data, id))
            .map((id) => (
              <ReceiptResult key={id} data={data} id={id} t={t} />
            ))}
        </li>
      ))}
    </ul>
  )
}

function blocked(key: CorrectionError['messageKey'], t: Copy) {
  const reasons: Record<CorrectionError['messageKey'], string> = {
    forbidden: t('Only Iris can correct payments.', '仅 Iris 可更正收款。'),
    invalid: t('Check the changes, bank date, amounts and reason.', '请核对更改内容、到账日期、金额和原因。'),
    stale: t('The record changed. Check the latest figures and review again.', '记录已更新，请核对最新金额后重新预览。'),
    key_reused: t('Check correction history before continuing.', '请先核对更正记录。'),
    unavailable: t(
      'Unable to verify the record. Check the bank and correction history first.',
      '暂时无法核实，请先核对银行记录和更正记录。',
    ),
    closed: t(
      'This booking is no longer eligible. Check dates and booking status.',
      '此预订暂不能更正，请核对日期及预订状态。',
    ),
    attendance: t('Attendance has been recorded. Check the activity first.', '已有出席记录，请先核对活动情况。'),
    excess: t(
      'The amount exceeds the balance. Check the bank entry and allocation.',
      '金额超过待付余额，请核对银行记录及分配金额。',
    ),
    redemption: t(
      'The payment would precede a points redemption. Check both records.',
      '收款时间将早于积分抵扣时间，请核对两笔记录。',
    ),
    rewards: t('Rewards are already recorded. Reconcile the points first.', '已有积分奖励记录，请先核对积分。'),
    refund: t('A refund is already recorded. Reconcile the refund first.', '已有退款记录，请先核对退款。'),
    claim: t('Check the original payment and its verification record.', '请核对原收款及核实记录。'),
    evidence_required: t('Link the original receipt to its bank entry first.', '请先将原收据与银行记录关联。'),
    evidence_conflict: t(
      'The receipts or linked bank entries do not support this change.',
      '收据或已关联的银行记录与本次更正不符。',
    ),
    sending: t('Receipt delivery is in progress. Check delivery before continuing.', '收据正在发送，请先确认发送结果。'),
    legacy_match: t(
      'Possible match. Link this earlier receipt before reviewing again.',
      '可能有重复收款，请先关联以下原收据，再重新核对。',
    ),
    possible_duplicate: t(
      'Check each matching receipt against a separate bank entry.',
      '请逐一核实每张收据对应独立的银行入账记录。',
    ),
    capacity: t('Check capacity for this activity.', '请核对本次活动的名额。'),
    availability: t('Check the shop and instructor calendars.', '请核对潜店和教练的档期。'),
    reconfirm: t('Reconfirm the places with the shop and instructor first.', '请先与潜店和教练重新确认名额。'),
    released: t('These places have been released. Check availability first.', '名额已释放，请先确认是否还有空位。'),
    protected_fee: t(
      'This would undo a protected settlement. Reconcile the agreed fee first.',
      '更正会影响已结清的费用，请先核对约定价格。',
    ),
    group_price: t(
      'This would change an agreed group price or deposit. Review the group first.',
      '更正会影响已约定的团体价或订金，请先核对全组费用。',
    ),
  }
  return reasons[key]
}

// The name, email and organiser are operator-entered. Compare them as they look
// when printed, but leave the original text intact for the form and review.
function diverLabels(parties: PortalData['tioman']['activities'][number]['parties']) {
  const key = (text: string | null) => (text ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  const roster = parties.flatMap((p) => p.participants.map((d) => ({ ...d, organiser: p.organiserName })))
  const labels = new Map<string, string>()
  for (const d of roster) {
    const others = roster.filter((other) => other.id !== d.id && key(other.name) === key(d.name))
    const email = key(d.email) && others.every((o) => key(o.email) !== key(d.email)) ? d.email : null
    const detail = email || d.organiser
    const label = others.length ? d.name + ' · ' + detail : d.name
    if (
      !key(d.name) ||
      (others.length && !key(detail)) ||
      Array.from(labels.values()).some((other) => key(other) === key(label))
    )
      return null
    labels.set(d.id, label)
  }
  return labels
}

function Impact({
  preview,
  data,
  t,
  statusLabel,
  labels,
}: {
  labels: Map<string, string>
  preview: CorrectionPreview
  data: PortalData
  t: Copy
  statusLabel: Props['statusLabel']
}) {
  const { impact } = preview
  const change = (a: string, b: string) => (a === b ? a : a + ' → ' + b)
  const balances = (currency: string, before: { netReceivedMinor: number; outstandingMinor: number }, after: typeof before) => {
    const amount = (n: number) => currency + '\u00a0' + decimal(n)
    return (
      <>
        <p>
          {t('Received', '已收')} · {change(amount(before.netReceivedMinor), amount(after.netReceivedMinor))}
        </p>
        <p>
          {t('Outstanding', '待付')} · {change(amount(before.outstandingMinor), amount(after.outstandingMinor))}
        </p>
      </>
    )
  }
  const place = (secured: boolean) => (secured ? t('Secured', '已锁定') : t('Not secured', '未锁定'))
  const deposit = (covered: boolean) => (covered ? t('Deposit covered', '订金已付足') : t('Deposit short', '订金不足'))
  return (
    <>
      <h3>{t('Before → after', '更正前 → 更正后')}</h3>
      {impact.flow === 'overseas'
        ? impact.balances.map((b) => (
            <section key={b.bookingId}>
              <strong>
                {b.name} · {b.bookingId}
              </strong>
              {balances(b.after.currency, b.before, b.after)}
              <p>{change(statusLabel(b.oldStatus), statusLabel(b.newStatus))}</p>
              {b.after.stages.map((s, i) => {
                const old = b.before.stages[i].receivedMinor
                if (old === s.receivedMinor) return null
                return (
                  <p key={s.id}>
                    {s.kind === 'final' ? t('Final payment', '尾款') : t('Deposit ', '订金 ') + s.position} · {b.after.currency}
                     {decimal(old)} → {b.after.currency} {decimal(s.receivedMinor)}
                  </p>
                )
              })}
            </section>
          ))
        : impact.balances.map((b) => (
            <section key={b.participantId}>
              <strong>{labels.get(b.participantId)}</strong>
              {balances('MYR', b.before, b.after)}
              <p>{change(deposit(b.before.depositQualified), deposit(b.after.depositQualified))}</p>
              <p>{change(place(b.before.placeSecured), place(b.after.placeSecured))}</p>
              {!b.after.placeSecured && b.holdStatus === 'held' && (
                <p>
                  {b.overdue ? t('Hold overdue. Review the place.', '预留已逾期，请核对名额。') : t('Held until ', '预留至 ')}
                  {b.holdDeadline}
                </p>
              )}
              {b.before.settledByStart !== b.after.settledByStart && (
                <p>
                  {b.after.settledByStart ? t('Paid by start day', '开始日已付清') : t('Unpaid at start', '开始日尚未付清')}
                </p>
              )}
            </section>
          ))}
      <section>
        <strong>{t('Receipts to withdraw', '将撤回的收据')}</strong>
        {impact.receipts.map((r) => {
          const prior = receipt(data, r.receiptId)!
          const printedName =
            'payerName' in r.before
              ? r.before.payerName
              : ('customerName' in r.before && typeof r.before.customerName === 'string' && r.before.customerName) ||
                r.before.bookingId
          return (
            <p key={r.receiptId}>
              {printedName} · {prior.number}
              {r.mailStatus && ' · ' + mailGuidance(r.mailStatus, t, false)}
              {r.after && 'bookingId' in r.after && (
                <>
                  {' '}
                  → {r.after.customerName} · {r.after.summary.currency} {decimal(r.after.amountMinor)} ·{' '}
                  <time>{r.after.paidOn}</time>
                </>
              )}
              {r.after && 'totalMinor' in r.after && (
                <>
                  {' '}
                  → MYR {decimal(r.after.totalMinor)} · <time>{r.after.bankDate}</time>
                </>
              )}
            </p>
          )
        })}
        {impact.survivorId && (
          <p>
            {impact.receipts.some((r) => r.receiptId === impact.survivorId)
              ? t('Keep the credit. Replace the receipt to update its totals.', '保留这笔入账，并按最新累计金额重新开具收据。')
              : t('Keep this receipt', '保留这张收据')}{' '}
            · {receipt(data, impact.survivorId)!.number}
          </p>
        )}
        <p>{t('A copy may already have been shared. Contact recipients privately.', '原收据可能已分享，请私下通知收件人。')}</p>
      </section>
      {impact.matches.length > 0 && (
        <section>
          <strong>{t('Possible matches', '可能重复的收款')}</strong>
          {impact.matches.map((m) => {
            const r = receipt(data, m.receiptId)
            return (
              <div key={m.receiptId}>
                <a className="text-link" href={url(m.receiptId)} target="_blank" rel="noreferrer">
                  <span>
                    {m.flow === 'tioman' ? t('Tioman', '刁曼岛') : t('Overseas', '海外行程')} ·{' '}
                    {r ? r.name + ' · ' + r.number : t('Check receipt', '核对收据')}
                  </span>
                </a>
                {r && (
                  <p>
                    <time>{r.date}</time> · {r.currency} {r.amount} · {hint(data, r.id, t)}
                  </p>
                )}
              </div>
            )
          })}
        </section>
      )}
    </>
  )
}

export default function PaymentCorrectionDialog({ data, id, link, locale, pending, onPending, statusLabel }: Props) {
  const t: Copy = (en, zh) => (locale === 'en' ? en : zh)
  const router = useRouter()
  const [original] = useState(() => receipt(data, id))
  const [duplicate, setDuplicate] = useState(false)
  const [error, setError] = useState<CorrectionError | null>(null)
  const [linkId, setLinkId] = useState(link ? id : '')
  const [linked, setLinked] = useState(false)
  const [preview, setPreview] = useState<CorrectionPreview | null>(null)
  const [distinct, setDistinct] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [saved, setSaved] = useState<SavedCorrection | null>(null)
  // Freeze exactly what Iris reviewed. A lost response must resend the same
  // operation, preview token and distinct-credit confirmation.
  const request = useRef<FormData | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const activity = original?.flow === 'tioman' ? original.activity : undefined
  const people = activity?.parties.flatMap((p) => p.participants) ?? []
  const labels = diverLabels(activity?.parties ?? [])
  const currentVersion = activity && data.tioman.activities.find((a) => a.id === activity.id)?.version
  const impact = preview?.impact
  const staleActivity =
    activity &&
    (error?.messageKey === 'stale' ||
      currentVersion !== activity.version ||
      (impact?.flow === 'tioman' &&
        (impact.shop !== activity.shop ||
          impact.startDay !== activity.startDay ||
          impact.balances.some((b) => !people.some((d) => d.id === b.participantId && d.name === b.name)))))
  const missingCopy =
    impact &&
    (impact.receipts.some((r) => !receipt(data, r.receiptId)?.number) ||
      (impact.survivorId && !receipt(data, impact.survivorId)?.number))
  const candidates =
    original && !data.corrections?.linked[id]
      ? (activity ? data.tioman.documents : data.receipts).flatMap((row) => {
          const r = receipt(data, row.id)
          return r &&
            r.id !== id &&
            r.flow === original.flow &&
            r.scope === original.scope &&
            r.currency === original.currency &&
            r.date === original.date &&
            r.amount === original.amount
            ? [r]
            : []
        })
      : []
  const match = linkId && receipt(data, linkId)
  const missingMatch = preview?.impact.matches.some((m) => !data.corrections?.linked[m.receiptId])
  const confirmBlocked = pending || !preview || missingMatch || (preview.impact.matches.length > 0 && !distinct)
  function done() {
    onPending(false)
    requestAnimationFrame(() => {
      feedback.current?.focus()
      feedback.current?.scrollIntoView({ block: 'start' })
    })
  }
  function invalidate() {
    setPreview(null)
    setDistinct(false)
    setError(null)
    setLinked(false)
    setLinkId('')
    request.current = null
  }
  async function associate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!match || pending) return
    const form = new FormData(e.currentTarget)
    form.set('receiptId', linkId)
    form.set('flow', match.flow)
    onPending(true)
    try {
      const result = await linkPaymentEvidence(form)
      if (result.status === 'linked') {
        invalidate()
        setLinked(true)
      } else setError({ status: 'error', messageKey: result.status === 'already_recorded' ? 'evidence_conflict' : 'invalid' })
    } catch {
      setError({ status: 'error', messageKey: 'unavailable' })
    } finally {
      done()
    }
  }
  async function run(save: boolean) {
    const form = request.current
    if (!form || pending) return
    onPending(true)
    try {
      const result = await (save ? saveCorrection(form) : previewCorrection(form))
      if (result.status === 'saved') {
        setSaved(result)
        router.refresh()
      } else if (result.status === 'preview') {
        setPreview(result)
        setError(null)
        setDistinct(false)
      } else if (save && result.messageKey === 'unavailable') setUncertain(true)
      else {
        invalidate()
        setUncertain(false)
        setError(result)
        if (result.messageKey === 'stale') router.refresh()
        if (result.messageKey === 'legacy_match' || result.messageKey === 'evidence_required') setLinkId(result.receiptId ?? id)
      }
    } catch {
      if (save) setUncertain(true)
      else setError({ status: 'error', messageKey: 'unavailable' })
    } finally {
      done()
    }
  }
  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!original || pending || preview || linkId || staleActivity || !labels) return
    const form = new FormData(e.currentTarget)
    form.set('receiptId', id)
    form.set('flow', original.flow)
    form.set('operationKey', crypto.randomUUID())
    if (activity) {
      form.set('activityId', activity.id)
      form.set('expectedVersion', String(activity.version))
      form.set('documentLocale', locale)
      if (!duplicate) {
        const allocations = people.flatMap((d) => {
          const key = 'split-' + d.id,
            amount = String(form.get(key) ?? '')
          form.delete(key)
          return Number(amount) > 0 ? [{ participantId: d.id, amount }] : []
        })
        form.set('allocations', JSON.stringify(allocations))
      }
    }
    request.current = form
    void run(false)
  }
  function save() {
    if (confirmBlocked || staleActivity || missingCopy || !labels || !preview || !request.current) return
    request.current.set('previewToken', preview.previewToken)
    if (distinct) request.current.set('confirmDistinct', 'on')
    void run(true)
  }
  if (!original) return <p role="alert">{blocked('stale', t)}</p>
  // A completed save or an exact retry remains valid even if the record has moved on.
  if (!saved && !uncertain && !pending && !link) {
    if (staleActivity)
      return (
        <p role="alert">
          {t(
            'The activity changed. Close this window and reopen the receipt to check the latest details.',
            '活动已更新，请关闭此窗口并重新打开收据，核对最新资料。',
          )}
        </p>
      )
    if (!labels)
      return (
        <p role="alert">
          {t(
            'Divers with the same name need a distinct email or organiser. Check the roster first.',
            '同名潜水员须有不同的邮箱或组织者，请先核对名单。',
          )}
        </p>
      )
    if (missingCopy)
      return (
        <p role="alert">
          {t(
            'The receipt list changed. Reload Money and review all affected copies.',
            '收据列表已更新，请刷新财务页面，重新核对所有受影响的收据。',
          )}
        </p>
      )
  }
  const label = (r: typeof original) => [r.name, r.number, r.date, r.currency + '\u00a0' + r.amount].join(' · ')
  return (
    <div className="payment-correction">
      {!saved && !link && !uncertain && (
        <form
          className="booking-form portal-form"
          onSubmit={review}
          onChange={(e) => {
            if (e.target.name !== 'shopReconfirmed') invalidate()
          }}
        >
          <div className="span-2">
            <a href={url(id)} target="_blank" rel="noreferrer" className="text-link">
              <span>
                {original.name} · {original.number} · <time>{original.date}</time> · {original.currency} {original.amount}
              </span>
            </a>
            {data.corrections?.linked[id] && <p>{hint(data, id, t)}</p>}
            {activity && (
              <p>
                {activity.shop} · {activity.startDay}
              </p>
            )}
          </div>
          {candidates.length > 0 && (
            <label className="span-2">
              {t('Correction', '更正方式')}
              <select
                disabled={pending}
                value={duplicate ? 'duplicate' : 'replace'}
                onChange={(e) => setDuplicate(e.target.value === 'duplicate')}
              >
                <option value="replace">{t('Change payment details', '更正收款资料')}</option>
                <option value="duplicate">{t('Remove a duplicate entry', '撤销重复登记')}</option>
              </select>
            </label>
          )}
          {duplicate ? (
            <label className="span-2">
              {t('Credit to keep', '保留的入账记录')}
              <select name="survivorId" disabled={pending} required defaultValue="">
                <option value="">{t('Select the original receipt', '选择原收据')}</option>
                {candidates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {label(r)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              {original.flow === 'overseas' && (
                <label className="span-2">
                  {t('Credit to booking', '入账预订')}
                  <select name="bookingId" required defaultValue={original.booking.id} disabled={pending}>
                    {data.manifest
                      .filter((b) => b.productId === original.scope && b.currency === original.currency && b.summary)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.customerName} · {b.id}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <label>
                {t('Amount received', '到账金额')} ({original.currency})
                <input
                  type="number"
                  step=".01"
                  min=".01"
                  name={activity ? 'total' : 'amount'}
                  defaultValue={original.amount}
                  required
                  disabled={pending}
                />
              </label>
              <label>
                {t('Bank date', '到账日期')}
                <input
                  type="date"
                  name={activity ? 'bankDate' : 'paidOn'}
                  defaultValue={original.date ?? ''}
                  required
                  disabled={pending}
                />
              </label>
              {activity && <strong className="span-2">{t('Allocate to divers (MYR)', '分配给潜水员（马币）')}</strong>}
              {people.map((d) => {
                const previous = d.sources.find((s) => s.receiptId === id)
                return (
                  <label key={d.id}>
                    {labels?.get(d.id)}
                    <input
                      type="number"
                      min="0"
                      step=".01"
                      name={'split-' + d.id}
                      defaultValue={previous ? decimal(previous.amountMinor) : ''}
                      disabled={pending}
                    />
                  </label>
                )
              })}
            </>
          )}
          <label className="span-2">
            {t('Private reason', '更正原因（仅 Iris 可见）')}
            <textarea required maxLength={500} rows={2} name="reason" disabled={pending} />
          </label>
          {error?.messageKey === 'reconfirm' && (
            <label className="span-2 portal-complete">
              <input name="shopReconfirmed" type="checkbox" required disabled={pending} />
              {t('I reconfirmed the places with the shop and instructor.', '我已与潜店和教练重新确认名额。')}
            </label>
          )}
          {!preview && !linkId && (
            <div className="portal-dialog-actions span-2">
              <button className="btn btn-primary" disabled={pending}>
                {t('Review changes', '核对更改')}
              </button>
            </div>
          )}
        </form>
      )}
      <div tabIndex={-1} ref={feedback} className="correction-review">
        {saved ? (
          <div role="status">
            <h3>{t('Correction saved', '更正已保存')}</h3>
            {saved.survivorId && <p>{t('Duplicate removed. No refund recorded.', '已撤销重复登记，未登记退款。')}</p>}
            {[...new Set([...saved.receiptIds, ...(saved.survivorId ? [saved.survivorId] : [])])].map((ref) => (
              <ReceiptResult key={ref} id={ref} data={data} t={t} forward={saved.forwardIds.includes(ref)} />
            ))}
            {saved.mailUnconfirmed && (
              <p>
                {t('Check forwarding in Money. Do not record the payment again.', '请到财务核对转发状态，切勿重复登记收款。')}
              </p>
            )}
          </div>
        ) : uncertain ? (
          <>
            <p role="alert">
              {blocked('unavailable', t)} {t('Do not record another payment.', '切勿重复登记收款。')}
            </p>
            <button className="btn btn-primary" onClick={() => run(true)} disabled={pending}>
              {t('Retry same correction', '重试同一笔更正')}
            </button>
          </>
        ) : (
          <>
            {linked && <p role="status">{t('Bank entry linked.', '已关联银行记录。')}</p>}
            {error && (
              <p className="portal-warning" role="alert">
                {blocked(error.messageKey, t)}
              </p>
            )}
            {!!linkId && !match && <p role="alert">{t('Reload Money to see this receipt.', '请刷新财务页面以查看该收据。')}</p>}
            {match && (
              <form className="booking-form portal-form" onSubmit={associate}>
                <a className="text-link span-2" href={url(linkId)} target="_blank" rel="noreferrer">
                  {label(match)}
                </a>
                <p className="span-2">
                  {t(
                    'Only link a separate credit. For a duplicate, correct the extra receipt instead.',
                    '仅关联独立的入账记录。如有重复，请更正多余的收据。',
                  )}
                </p>
                <PaymentEvidenceFields locale={locale} pending={pending} />
                <div className="portal-dialog-actions span-2">
                  <button className="btn btn-primary" disabled={pending}>
                    {t('Link bank entry', '关联银行记录')}
                  </button>
                </div>
              </form>
            )}
            {preview && labels && !missingCopy && (
              <>
                {missingMatch && (
                  <p role="alert">
                    {t(
                      'A matching receipt is missing. Reload Money and review again.',
                      '缺少相符收据，请刷新财务页面并重新核对。',
                    )}
                  </p>
                )}
                <Impact preview={preview} t={t} data={data} statusLabel={statusLabel} labels={labels} />
                {!!preview.impact.matches.length && (
                  <label className="portal-complete">
                    <input
                      name="confirmDistinct"
                      type="checkbox"
                      checked={distinct}
                      onChange={(e) => setDistinct(e.target.checked)}
                      disabled={pending}
                    />
                    {t(
                      'I verified a separate bank credit for each matching receipt.',
                      '我已核实每张相符收据均对应独立的银行入账记录。',
                    )}
                  </label>
                )}
                <div className="portal-dialog-actions">
                  <button className="btn btn-primary" disabled={confirmBlocked} onClick={save}>
                    {t('Save correction', '保存更正')}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
