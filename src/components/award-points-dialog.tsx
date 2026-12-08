'use client'

import { useEffect, useRef, useState } from 'react'
import { awardManualPoints, readManualAwardReceipt, searchAwardMembers, type ManualAwardResult } from '@/lib/manual-points-actions'
import { localCalendarDate } from '@/lib/payment-schedule'
import { pick, type Locale } from '@/lib/use-locale'
import PortalDialog from './portal-dialog'

type SearchPage = Awaited<ReturnType<typeof searchAwardMembers>>
type Member = SearchPage['members'][number]
type Award = Parameters<typeof awardManualPoints>[0]
type Receipt = Extract<ManualAwardResult, { status: 'awarded' }>
type AwardError = Exclude<ManualAwardResult['status'], 'awarded'> | 'uncertain' | 'storage'
const maxPoints = 2147483647
const pendingKey = 'okim-pending-manual-points'
const secondaryButton = 'btn btn-secondary btn-compact'

function MemberResults({ query, locale, selected, toggle }: {
  query: string
  locale: Locale
  selected: Member[]
  toggle: (member: Member) => void
}) {
  const t = (en: string, zh: string) => pick(locale, en, zh)
  const [page, setPage] = useState<SearchPage>({ members: [], more: false })
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const result = await searchAwardMembers(query, offset)
        if (active) {
          setPage(previous => {
            const members = new Map(previous.members.map(member => [member.id, member]))
            for (const member of result.members) members.set(member.id, member)
            return { members: [...members.values()], more: result.more }
          })
        }
      } catch {
        if (active) setFailed(true)
      } finally {
        if (active) setLoading(false)
      }
    }, query && offset === 0 ? 220 : 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, offset, retry])

  return <div className="award-member-list" role="group" aria-label={t('Verified members', '已验证的会员')} aria-busy={loading}>
    {page.members.map(member => (
      <label key={member.id} className="award-member">
        <input type="checkbox" checked={selected.some(item => item.id === member.id)}
          onChange={() => toggle(member)} />
        <span><strong>{member.name || t('Name pending', '待填姓名')}</strong><small>{member.email}</small></span>
      </label>
    ))}
    {loading && <p>{t('Loading members…', '正在加载会员…')}</p>}
    {failed && <div role="alert">
      <p>{t('Could not load members.', '无法加载会员名单。')}</p>
      <button type="button" className={secondaryButton} onClick={() => {
        setLoading(true)
        setFailed(false)
        setRetry(n => n + 1)
      }}>{t('Retry search', '重新搜索')}</button>
    </div>}
    {!loading && !failed && (page.more
      ? <button type="button" className={secondaryButton} onClick={() => {
        setLoading(true)
        setOffset(offset + 20)
      }}>{t('Load more members', '加载更多会员')}</button>
      : !page.members.length && <p>{t('No matching members.', '没有找到符合条件的会员。')}</p>)}
  </div>
}

export default function AwardPointsDialog({ locale }: { locale: Locale }) {
  const t = (en: string, zh: string) => pick(locale, en, zh)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Member[]>([])
  const [review, setReview] = useState(false)
  const [amount, setAmount] = useState('')
  const [expiry, setExpiry] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [unconfirmed, setUnconfirmed] = useState<Award | null>(null)
  const [recovering, setRecovering] = useState(false)
  const [checkingReceipt, setCheckingReceipt] = useState(false)
  const lookupVersion = useRef(0)
  const [error, setError] = useState<AwardError | null>(null)
  const [ineligible, setIneligible] = useState<string[]>([])
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const count = selected.length
  const points = Number(amount)
  const validAmount = Number.isInteger(points) && points > 0 && points <= maxPoints
  const today = open ? localCalendarDate(new Date(), 'Asia/Kuala_Lumpur') : ''
  const canAward = count > 0 && validAmount && Number.isSafeInteger(count * points) &&
    expiry.length === 10 && expiry >= today && !!reason.trim() && !ineligible.length
  const membersLabel = (n: number) => t(n === 1 ? '1 member' : n + ' members', n + ' 位会员')
  const pointsLabel = (n: number) => t(n === 1 ? '1 point' : n + ' points', n + ' 积分')
  const actionLabel = count && validAmount
    ? t('Award ' + pointsLabel(points) + ' each to ' + membersLabel(count), '向 ' + membersLabel(count) + '各发放 ' + pointsLabel(points))
    : t('Confirm award', '确认发放')

  useEffect(() => () => { lookupVersion.current++ }, [])

  function toggle(member: Member) {
    setSelected(previous => previous.some(item => item.id === member.id)
      ? previous.filter(item => item.id !== member.id)
      : [...previous, member])
    setIneligible(previous => previous.filter(id => id !== member.id))
  }

  function reset() {
    setQuery('')
    setSelected([])
    setReview(false)
    setAmount('')
    setExpiry('')
    setReason('')
    setError(null)
    setIneligible([])
    setReceipt(null)
    setUnconfirmed(null)
    setRecovering(false)
  }

  async function show() {
    setOpen(true)
    if (error === 'conflict') return
    const version = ++lookupVersion.current
    let key: string | null
    try {
      key = sessionStorage.getItem(pendingKey)
    } catch {
      setError('storage')
      return
    }
    setRecovering(!!key)
    if (!key) return
    setCheckingReceipt(true)
    try {
      const saved = await readManualAwardReceipt(key)
      if (version === lookupVersion.current && saved && sessionStorage.getItem(pendingKey) === key) {
        sessionStorage.removeItem(pendingKey)
        setRecovering(false)
        setUnconfirmed(null)
        setReceipt({ status: 'awarded', ...saved })
      }
    } catch {
      // An unavailable receipt can still be recovered by retrying the original key.
    } finally {
      if (version === lookupVersion.current) setCheckingReceipt(false)
    }
  }

  function close() {
    lookupVersion.current++
    setCheckingReceipt(false)
    setOpen(false)
    if (!unconfirmed && !recovering && error !== 'conflict') reset()
  }

  async function submit() {
    if (sending.current || error === 'conflict' || (!unconfirmed && !canAward)) return
    // Store only the idempotency key. A refresh must never silently start a second award.
    let key: string
    try {
      key = unconfirmed?.key ?? sessionStorage.getItem(pendingKey) ?? crypto.randomUUID()
      sessionStorage.setItem(pendingKey, key)
    } catch {
      setError('storage')
      return
    }
    const request = unconfirmed ?? {
      key, memberIds: selected.map(member => member.id),
      points, expiryDate: expiry, reason: reason.trim(),
    }
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await awardManualPoints(request)
      if (result.status !== 'conflict' && result.status !== 'unauthorized') {
        sessionStorage.removeItem(pendingKey)
        setRecovering(false)
        setUnconfirmed(null)
      }
      if (result.status === 'awarded') {
        setReceipt(result)
      } else {
        if (result.status === 'unauthorized') setUnconfirmed(request)
        setError(result.status)
        if (result.status === 'ineligible') {
          setIneligible(result.ids)
          setReview(true)
        }
      }
    } catch {
      setUnconfirmed(request)
      setError('uncertain')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <>
    <button type="button" className="btn btn-secondary" onClick={show}>
      {t('Award points', '发放积分')}
    </button>
    <PortalDialog open={open} title={t('Award points', '发放积分')} closeLabel={t('Close', '关闭')} pending={busy} onClose={close}>
      {receipt ? <p role="status">
        {t('Awarded ' + pointsLabel(receipt.total) + ' to ' + membersLabel(receipt.count) + '.',
          '已向 ' + membersLabel(receipt.count) + '发放共 ' + pointsLabel(receipt.total) + '。')}
      </p> : open && checkingReceipt ? <p role="status">{t('Checking the previous award…', '正在核实上次发放记录…')}</p>
        : open && error === 'conflict' ? <div className="award-points">
        <p role="alert">{t('A different award was already saved with this request. Check the points ledger before starting another award.',
          '此请求已保存另一笔积分。请先核对积分明细，再开始新的发放。')}</p>
        <button type="button" className="btn btn-secondary" onClick={() => {
          sessionStorage.removeItem(pendingKey)
          reset()
        }}>{t('I checked the ledger. Start a new award', '我已核对明细，开始新的发放')}</button>
      </div> : open && <div className="award-points">
        {recovering && !unconfirmed && <p>{t('An earlier award is unconfirmed. Enter the same members, points, last day and reason to retry it.',
          '上次发放结果尚未确认。请重新选择相同会员，填写相同的积分、截止日期和原因后重试。')}</p>}
        <fieldset disabled={busy || !!unconfirmed} className="award-picker booking-form">
          <label>{t('Search members by name or email', '按姓名或邮箱搜索会员')}
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <MemberResults key={query.trim()} query={query.trim()} locale={locale} selected={selected} toggle={toggle} />
          <button type="button" className="award-review" aria-expanded={review} aria-controls="award-selected"
            onClick={() => setReview(!review)} disabled={!count}>
            {t(count + ' selected', '已选 ' + count + ' 位会员')}
            {count > 0 && <span aria-hidden="true">{review ? ' ▴' : ' ▾'}</span>}
          </button>
          <ul id="award-selected" className="award-selected" hidden={!review || !count}>
            {selected.map(member => <li key={member.id}>
              <span><strong>{member.name || member.email}</strong><small>{member.email}</small>
                {ineligible.includes(member.id) && <small>{t('No longer eligible', '已不符合条件')}</small>}
              </span>
              <button type="button" className={secondaryButton} onClick={() => toggle(member)}
                aria-label={t('Remove ' + member.email, '移除 ' + member.email)}>{t('Remove', '移除')}</button>
            </li>)}
          </ul>
        </fieldset>
        <form className="booking-form" onSubmit={e => { e.preventDefault(); void submit() }}>
          <fieldset disabled={busy || !!unconfirmed} className="award-fields">
            <label>{t('Points per member', '每位会员的积分')}
              <input type="number" min="1" max={maxPoints} step="1" required value={amount} onChange={e => setAmount(e.target.value)} />
            </label>
            <label>{t('Last day to use points (Malaysia)', '积分使用截止日（马来西亚时间）')}
              <input type="date" min={today} max="9999-12-31" required value={expiry} onChange={e => setExpiry(e.target.value)} />
            </label>
            <label>{t('Reason (only visible to Iris)', '发放原因（仅 Iris 可见）')}
              <textarea rows={2} required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
            </label>
          </fieldset>
          {error && (error !== 'ineligible' || ineligible.length > 0) && <p role="alert">
            {error === 'uncertain' && t('The award could not be confirmed. Retry to check this same award.', '尚未确认是否已发放，请重试以核实这笔积分。')}
            {error === 'ineligible' && !!ineligible.length && t('No points were awarded. Remove the ineligible members from your selection.', '未发放积分。请从已选名单中移除不再符合条件的会员。')}
            {error === 'invalid' && t('Check the points, last day and reason, then try again.', '请核对积分、截止日期和原因后重试。')}
            {error === 'unauthorized' && t('Sign in as Iris to award points.', '请以 Iris 的账户登录后发放积分。')}
            {error === 'storage' && t('Allow browser storage for this tab so the award can be retried safely.', '请允许此标签页使用浏览器存储，以便安全重试。')}
          </p>}
          <div className="award-footer">
            <strong>{t('Total', '合计')} · {pointsLabel(validAmount ? count * points : 0)}</strong>
            <button type="submit" className="btn btn-primary" disabled={busy || (!unconfirmed && !canAward)}>
              {busy ? t('Saving…', '正在保存…') : unconfirmed ? t('Retry this award', '重试本次发放') : actionLabel}
            </button>
          </div>
        </form>
      </div>}
    </PortalDialog>
  </>
}
