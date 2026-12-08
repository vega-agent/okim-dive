'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { TiomanChannel, TiomanKind } from '@/db/schema'
import {
  saveTiomanBooking,
  changeTiomanHold,
  manageTiomanRoster,
  type TiomanResult,
} from '@/lib/tioman-booking-actions'
import type { PortalInquiry, TiomanActivity, TiomanParty, TiomanPortalData } from '@/lib/tioman-portal-data'
import { courseTierDefaults, kindLabels, tiomanInquiryKind } from '@/lib/tioman-options'
import type { Locale } from '@/lib/use-locale'
import { prospectiveTierMinor } from '@/lib/tioman-pricing'
import TiomanOutcomes from './tioman-outcomes'
import TiomanAdjustments from './tioman-adjustments'
import TiomanPaymentForm from './tioman-payment-form'
import PortalDialog from './portal-dialog'
import TiomanRosterShare from './tioman-roster-share'

type T = (en: string, zh: string) => string
const translate =
  (locale: Locale): T =>
  (en, zh) =>
    locale === 'zh' ? zh : en
const money = (minor: number) => <span className="tioman-money">RM {(minor / 100).toFixed(2)}</span>
const deliveryLabels = {
  withdrawn: ['Withdrawn', '已退出'],
  supplier_cancelled: ['Cancelled by supplier', '供应方已取消'],
  reschedule_required: ['Awaiting a new date', '待另约日期'],
  partial_delivered: ['Partly delivered', '已完成部分活动'],
} as const
const channelLabels: Record<TiomanChannel, [string, string]> = {
  website: ['Website enquiry', '网站咨询'],
  whatsapp: ['WhatsApp', 'WhatsApp'],
  walk_in: ['Walk-in', '到店咨询'],
  returning: ['Returning diver', '回访潜水员'],
  other: ['Other', '其他'],
}
type Editor =
  | { mode: 'create'; source?: PortalInquiry }
  | { mode: 'reschedule' | 'grow' | 'rotate'; activity: TiomanActivity; party: TiomanParty }
  | { mode: 'correct'; activity: TiomanActivity; party: TiomanParty; diver: TiomanParty['participants'][number] }
  | { mode: 'remove'; activity: TiomanActivity; party: TiomanParty; place: TiomanParty['pendingPlaces'][number] }
  | { mode: 'extend' | 'release'; activity: TiomanActivity; party: TiomanParty }
const held = (p: TiomanParty, today: string, t: T) =>
  p.holdStatus === 'released'
    ? t('Released', '已释放名额')
    : p.holdStatus === 'quoted'
      ? t('Subject to shop reconfirmation', '需潜店再次确认')
      : p.holdDeadline && p.holdDeadline < today
        ? t('Hold overdue', '保留期限已过')
        : t('Space held', '已保留名额')
const editorTitles: Record<Editor['mode'], [string, string]> = {
  create: ['New Tioman booking', '新增刁曼岛预订'],
  reschedule: ['Edit class arrangements', '更改班次安排'],
  extend: ['Set or extend hold', '设置或延长保留'],
  release: ['Release places', '释放名额'],
  grow: ['Add places', '增加名额'],
  rotate: ['Replace link', '更换链接'],
  remove: ['Remove place', '移除名额'],
  correct: ['Correct diver details', '更正潜水员资料'],
}
const title = (editor: Editor, t: T) => t(...editorTitles[editor.mode])

function occupiedPlaces(activity: TiomanActivity) {
  return activity.parties.reduce(
    (sum, party) =>
      party.holdStatus === 'released'
        ? sum
        : sum + party.pendingPlaces.length + party.participants.filter((d) => d.deliveryState === 'active').length,
    0,
  )
}

function organiserGroups(activity: TiomanActivity) {
  const groups = new Map<string, TiomanParty[]>()
  for (const party of activity.parties) {
    const key = party.rosterId ?? party.id
    const holds = groups.get(key) ?? []
    holds.push(party)
    groups.set(key, holds)
  }
  return Array.from(groups.values())
}
function activityLine(activity: TiomanActivity, t: T) {
  return [
    t(...kindLabels[activity.kind]),
    activity.startDay + (activity.startDay === activity.endDay ? '' : ' – ' + activity.endDay),
    activity.shop,
  ].join(' · ')
}
export function InquiryFacts({ inquiry: i, locale }: { inquiry: PortalInquiry; locale: Locale }) {
  const t = translate(locale)
  const kind = tiomanInquiryKind(i.interestDetail)
  return (
    <>
      {kind && <span className="portal-row-sub">{t(...kindLabels[kind])}</span>}
      <span className="portal-row-sub">
        {i.email}
        {i.whatsapp && ' · WhatsApp ' + i.whatsapp}
      </span>
      {(i.preferredDates || i.groupSize) && (
        <span className="portal-row-sub">
          {[
            i.preferredDates && t('Requested dates', '意向日期') + ' · ' + i.preferredDates,
            i.groupSize && t('Group size', '人数') + ' · ' + i.groupSize,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      )}
      {i.certification && <span className="portal-row-sub">{t('Certification level', '认证级别')} · {i.certification}</span>}
      <span className="portal-row-sub">{i.message}</span>
    </>
  )
}
export default function TiomanBookings({
  inviteRoster,
  data,
  inquiries,
  source,
  clearSource,
  locale,
}: {
  inviteRoster?: (source: import('./portal-divers').RosterInvite) => void
  data: TiomanPortalData
  inquiries: PortalInquiry[]
  source: PortalInquiry | null
  clearSource: () => void
  locale: Locale
}) {
  const t = translate(locale)
  const [editing, setEditing] = useState<Editor | null>(null)
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(false)
  const [foldOpen, setFoldOpen] = useState(data.overdueCount > 0 || data.pendingDivers > 0)
  const editor: Editor | null = source ? { mode: 'create', source } : editing
  const history = inquiries.filter((i) => i.status === 'handled' && tiomanInquiryKind(i.interestDetail))
  const linked = new Set(data.activities.flatMap((a) => a.parties.map((p) => p.sourceInquiryId)))
  function close() {
    setEditing(null)
    clearSource()
  }
  return (
    <>
      <div className="portal-trips-top">
        <button
          className="btn btn-primary"
          onClick={() => {
            setSaved(false)
            setEditing({ mode: 'create' })
          }}
        >
          {t('New Tioman booking', '新增刁曼岛预订')}
        </button>
        {saved && <span role="status">{t('Booking updated', '预订已更新')}</span>}
      </div>
      {(data.activities.length > 0 || history.length > 0) && (
        <details
          className="portal-fold"
          id="tioman-bookings"
          open={foldOpen}
          onToggle={(e) => setFoldOpen(e.currentTarget.open)}
        >
          <summary className="portal-fold-head">
            <img className="portal-fold-icon" src="/assets/icons/ui-diver.webp" alt="" width="20" height="20" />
            <h2>{t('Tioman bookings', '刁曼岛预订')}</h2>
            {data.pendingDivers > 0 && (
              <span className="status-badge tone-pending">
                {t('Divers to review', '待处理潜水员')} · {data.pendingDivers}
              </span>
            )}
            {data.overdueCount > 0 && (
              <span className="status-badge tone-pending">
                {t('Overdue holds', '保留逾期')} · {data.overdueCount}
              </span>
            )}
            <span className="portal-fold-chevron" aria-hidden="true" />
          </summary>
          <div className="portal-fold-body">
            {data.activities.map((a) => {
              const active = a.parties.find((p) => p.holdStatus !== 'released')
              const instructor = data.instructors.find((i) => i.id === a.instructorId)
              return (
                <article className="portal-trip-card" key={a.id}>
                  <div className="portal-trip-head">
                    <h3>{t(...kindLabels[a.kind])}</h3>
                    <span>
                      {a.startDay} – {a.endDay}
                    </span>
                  </div>
                  <p className="portal-trip-facts">
                    {instructor?.name} · {a.shop} ·{' '}
                    {a.privateGroup ? t('Private group', '私人团组') : t('Shared group', '可合班')} ·{' '}
                    {t('Capacity', '名额')} {a.capacity}
                  </p>
                  {organiserGroups(a).map((holds) => {
                    const currentHold = holds.find(
                      (p) => p.holdStatus === 'held' && p.holdDeadline && p.holdDeadline >= data.today,
                    )
                    const owner = currentHold ?? holds.find((p) => p.holdStatus !== 'released') ?? holds[0]
                    const canManage = data.manageRosters && owner.holdStatus !== 'released'
                    return (
                      <div key={owner.rosterId ?? owner.id} className="tioman-party">
                        <strong>{owner.organiserName}</strong> ·{' '}
                        {t(...channelLabels[(holds.find((p) => p.sourceInquiryId) ?? owner).intakeChannel])}
                        <p className="portal-trip-facts">
                          {[owner.organiserEmail, owner.organiserPhone].filter(Boolean).join(' · ')}
                        </p>
                        {canManage && owner.rosterUrl && (
                          <TiomanRosterShare key={owner.rosterUrl} url={owner.rosterUrl} locale={locale} />
                        )}
                        {canManage && (
                          <div className="portal-trip-actions">
                            {occupiedPlaces(a) < a.capacity && !a.attendanceRecorded && (
                              <button
                                className="btn btn-secondary btn-compact"
                                onClick={() => setEditing({ mode: 'grow', activity: a, party: owner })}
                              >
                                {t(...editorTitles.grow)}
                              </button>
                            )}
                            {currentHold && owner.rosterId && (
                              <button
                                className="btn btn-secondary btn-compact"
                                onClick={() => setEditing({ mode: 'rotate', activity: a, party: owner })}
                              >
                                {t(...editorTitles.rotate)}
                              </button>
                            )}
                          </div>
                        )}
                        {holds.map((p) => (
                          <div key={p.id} className="tioman-hold">
                            {holds.length > 1 && (
                              <strong>
                                {t('Places in this hold', '本次保留名额')} ·{' '}
                                {p.pendingPlaces.length + p.participants.length}
                              </strong>
                            )}
                            <p>
                              {p.pendingPlaces.length === 0 &&
                              p.participants.length > 0 &&
                              p.participants.every((d) => d.placeSecuredAt)
                                ? t('Places confirmed', '名额已确认')
                                : held(p, data.today, t)}
                              {p.holdDeadline &&
                                (p.pendingPlaces.length > 0 || p.participants.some((d) => !d.placeSecuredAt)) &&
                                ' · ' + t('Deadline', '截止日期') + ' ' + p.holdDeadline}
                            </p>
                            {p.pendingPlaces.length > 0 && p.holdStatus !== 'released' && (
                              <p>
                                {t('Places awaiting submission', '待提交的名额')} · {p.pendingPlaces.length}
                              </p>
                            )}
                            <ul>
                              {p.holdStatus !== 'released' &&
                                p.pendingPlaces.map((place, index) => (
                                  <li key={place.id}>
                                    {place.name || t('Place', '名额') + ' ' + (index + 1)}
                                    {place.email && ' · ' + place.email} · {t('Fee', '费用')} {money(place.priceMinor)}{' '}
                                    · {t('Deposit', '订金')} {money(place.depositMinor)}
                                    {canManage && (
                                      <div>
                                        <button
                                          className="btn btn-secondary btn-compact"
                                          onClick={() => setEditing({ mode: 'remove', activity: a, party: p, place })}
                                        >
                                          {t(...editorTitles.remove)}
                                        </button>
                                      </div>
                                    )}
                                  </li>
                                ))}
                              {p.participants.map((d) => (
                                <li key={d.id}>
                                  {d.name}
                                  {inviteRoster && (
                                    <button
                                      className="btn btn-secondary btn-compact"
                                      onClick={() =>
                                        inviteRoster({ source: 'participant', id: d.id, email: d.email ?? '' })
                                      }
                                    >
                                      {t('Invite to My Okim', '邀请加入 My Okim')}
                                    </button>
                                  )}
                                  {d.deliveryState !== 'active'
                                    ? ' · ' + t(deliveryLabels[d.deliveryState][0], deliveryLabels[d.deliveryState][1])
                                    : d.placeSecuredAt && ' · ' + t('Place confirmed', '名额已确认')}
                                  {d.email && ' · ' + d.email} · {t('Fee', '费用')} {money(d.feeMinor)} ·{' '}
                                  {t('Deposit', '订金')} {money(d.depositMinor)}
                                  <div>
                                    {t('Received', '已收')} {money(d.grossReceivedMinor)} · {t('Outstanding', '待收')}{' '}
                                    {money(d.outstandingMinor)}
                                  </div>
                                  {d.actualRefundsMinor > 0 && (
                                    <div>
                                      {t('Refunded', '已退')} {money(d.actualRefundsMinor)} ·{' '}
                                      {t('Net received', '实收净额')} {money(d.netReceivedMinor)}
                                    </div>
                                  )}
                                  {d.refundDueMinor > 0 && (
                                    <div>
                                      {t('Refund due', '应退')} {money(d.refundDueMinor)}
                                    </div>
                                  )}
                                  {canManage && p.holdStatus !== 'released' && d.deliveryState === 'active' && (
                                    <button
                                      className="btn btn-secondary btn-compact"
                                      onClick={() => setEditing({ mode: 'correct', activity: a, party: p, diver: d })}
                                    >
                                      {t(...editorTitles.correct)}
                                    </button>
                                  )}
                                  <TiomanOutcomes
                                    activity={a}
                                    diver={d}
                                    today={data.today}
                                    instructors={data.instructors}
                                    locale={locale}
                                  />
                                  <TiomanAdjustments activity={a} diver={d} today={data.today} locale={locale} />
                                </li>
                              ))}
                            </ul>
                            {(!p.rosterId || data.manageRosters) &&
                              p.holdStatus !== 'released' &&
                              (p.pendingPlaces.length > 0 || p.participants.some((d) => !d.placeSecuredAt)) && (
                                <div className="portal-trip-actions">
                                  <button
                                    className="btn btn-secondary btn-compact"
                                    onClick={() => setEditing({ mode: 'extend', activity: a, party: p })}
                                  >
                                    {t('Set or extend hold', '设置或延长保留')}
                                  </button>
                                  {p.participants.every((d) => d.grossReceivedMinor === 0) && (
                                    <button
                                      className="btn btn-secondary btn-compact"
                                      onClick={() => setEditing({ mode: 'release', activity: a, party: p })}
                                    >
                                      {t('Release places', '释放名额')}
                                    </button>
                                  )}
                                </div>
                              )}
                          </div>
                        ))}
                      </div>
                    )
                  })}
                  {a.parties.some((p) => p.participants.some((d) => d.sources.length > 0)) && (
                    <details className="portal-trip-manifest">
                      <summary>{t('Transfer receipts', '转账收据')}</summary>
                      <ul>
                        {Array.from(
                          new Map(
                            a.parties.flatMap((p) =>
                              p.participants.flatMap((d) => d.sources.map((s) => [s.receiptId, s] as const)),
                            ),
                          ).values(),
                        ).map((s) => (
                          <li key={s.receiptId}>
                            <a href={'/receipt/' + encodeURIComponent(s.receiptId)}>
                              {s.bankDate} · {s.payerName} · {s.reference}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <TiomanPaymentForm activity={a} today={data.today} locale={locale} />
                  {active && (
                    <div className="portal-trip-actions">
                      <button
                        className="btn btn-secondary btn-compact"
                        onClick={() => setEditing({ mode: 'reschedule', activity: a, party: active })}
                      >
                        {t('Edit class arrangements', '更改班次安排')}
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
            {history.length > 0 && (
              <details className="portal-trip-manifest">
                <summary>
                  {t('Handled enquiries', '已处理咨询')} ({history.length})
                </summary>
                <ul className="portal-list">
                  {history.map((i) => (
                    <li key={i.id} className="portal-row">
                      <div className="portal-row-main">
                        <strong>{i.name}</strong>
                        <InquiryFacts inquiry={i} locale={locale} />
                      </div>
                      {linked.has(i.id) ? (
                        <span>{t('Converted to booking', '已建立预订')}</span>
                      ) : (
                        <button className="btn btn-secondary" onClick={() => setEditing({ mode: 'create', source: i })}>
                          {t('Create booking', '建立预订')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </details>
      )}
      <PortalDialog
        open={!!editor}
        pending={pending}
        onClose={close}
        closeLabel={t('Close', '关闭')}
        title={editor ? title(editor, t) : ''}
      >
        {editor && (
          <EditorForm
            editor={editor}
            t={t}
            data={data}
            setPending={setPending}
            pending={pending}
            close={close}
            onSave={() => {
              setSaved(true)
              close()
              setFoldOpen(true)
            }}
          />
        )}
      </PortalDialog>
    </>
  )
}

function Check({
  name,
  children,
  required = false,
  initial = false,
}: {
  name: string
  children: string
  required?: boolean
  initial?: boolean
}) {
  return (
    <label className="portal-consent span-2">
      <input type="checkbox" name={name} defaultChecked={initial} required={required} />
      {children}
    </label>
  )
}
const errors: Record<string, [string, string]> = {
  dates: ['Check the agreed start and end dates.', '请核对商定的起止日期。'],
  deadline: [
    'Check the deadline. An extension must move an existing hold forward.',
    '请核对截止日期。延长保留时，新日期须晚于原有期限。',
  ],
  organiserPhone: [
    'Enter the organiser’s WhatsApp number with + and the country code.',
    '请填写联系人的 WhatsApp 号码，包括加号和国家代码。',
  ],
  duplicateEmail: [
    'Each diver on this activity needs a different email address.',
    '同一活动中的每位潜水员须使用不同的邮箱。',
  ],
  organiserName: ['Enter the organiser’s name.', '请输入联系人姓名。'],
  organiserEmail: ['Check the organiser’s email.', '请核对联系人的邮箱。'],
  participantEmail: ['Check the diver’s email.', '请核对潜水员的邮箱。'],
  participants: ['Enter a name for each diver.', '请填写每位潜水员的姓名。'],
  price: ['Enter a positive fee for each diver.', '请为每位潜水员填写有效费用。'],
  deposit: ['Check the deposit against the quoted fee.', '请核对订金与报价。'],
  tiers: ['Enter a positive rate for each group size.', '请为各组人数填写有效价格。'],
  capacity: [
    'This group exceeds the confirmed capacity. Review the group size or choose another class.',
    '人数超出已确认名额。请核对人数或选择其他班次。',
  ],
  privateConsent: ['Confirm the private group agreed to share.', '请确认私人团组同意合班。'],
  extraSpace: ['Confirm extra places with the shop.', '请确认潜店可增加名额。'],
  shop: ['Enter the confirmed shop.', '请填写已确认的潜店。'],
  delegateName: ['Enter the instructor’s name.', '请填写教练姓名。'],
  attendanceHistory: [
    'Attendance is already recorded. Use an individual return visit to arrange later dates.',
    '已有出席记录。后续日期请通过个人返访安排。',
  ],
  shopConfirmed: ['Confirm the shop for these dates.', '请确认潜店已同意该日期安排。'],
  instructorConfirmed: ['Confirm the named instructor for these dates.', '请确认该教练已同意该日期安排。'],
  rewardEmail: ['Review email corrections in the diver’s points details.', '请在该潜水员的积分详情中核对邮箱更正。'],
  shopHoldGranted: ['Confirm that the shop granted the hold.', '请确认潜店已同意保留名额。'],
  shopHoldConfirmed: ['Confirm that the shop granted the hold.', '请确认潜店已同意保留名额。'],
}
function notice(result: TiomanResult | 'failed', t: T) {
  if (result === 'failed') return t('Save failed. Check the booking and try again.', '保存失败，请核对预订后重试。')
  if (result.status === 'conflict')
    return (
      t('Instructor unavailable', '教练档期冲突') +
      ' · ' +
      result.conflicts
        .map((c) =>
          [
            c.kind === 'trip' ? t('Scheduled trip', '既定行程') : t('Tioman activity', '刁曼岛活动'),
            c.startDay + ' – ' + c.endDay,
          ].join(' · '),
        )
        .join(', ')
    )
  if (result.status === 'stale' || result.status === 'converted')
    return result.status === 'stale'
      ? t(
          'This booking changed. Close this form and review the updated booking.',
          '此预订已更改。请关闭表单并核对最新预订。',
        )
      : t('This enquiry already has a booking. Close this form to review it.', '这则咨询已建立预订。请关闭表单查看。')
  if (result.status === 'invalid' && errors[result.field]) return t(...errors[result.field])
  return t('Check the booking details and try again.', '请核对预订详情后重试。')
}
function EditorForm({
  editor,
  data,
  t,
  pending,
  setPending,
  onSave,
  close,
}: {
  editor: Editor
  data: TiomanPortalData
  t: T
  pending: boolean
  setPending: (v: boolean) => void
  onSave: () => void
  close: () => void
}) {
  const router = useRouter()
  const activity = editor.mode === 'create' ? null : editor.activity
  const source = editor.mode === 'create' ? editor.source : undefined
  const [selected, setSelected] = useState<TiomanActivity | null>(null)
  const [kind, setKind] = useState<TiomanKind>((source && tiomanInquiryKind(source.interestDetail)) || 'fun_dive')
  const [instructor, setInstructor] = useState(
    activity?.instructorId ?? data.instructors.find((i) => i.isIris)?.id ?? '',
  )
  const [instructorRevision, setInstructorRevision] = useState(0)
  const [shopRevision, setShopRevision] = useState(0)
  const [deadlineRevision, setDeadlineRevision] = useState(0)
  const [entryMode, setEntryMode] = useState('manual')
  const [divers, setDivers] = useState([{ id: 0, price: '' }])
  const nextDiver = useRef(1)
  const [result, setResult] = useState<TiomanResult | 'failed' | null>(null)
  const intent = useRef({ payload: '', key: '' })
  const alert = useRef<HTMLParagraphElement>(null)
  const booking = editor.mode === 'create'
  const growing = editor.mode === 'grow'
  const byOrganiser = growing || entryMode === 'organiser'
  const correctionReward = editor.mode === 'correct' ? editor.diver.reward : null
  const correctEmailUnderPoints = Boolean(correctionReward?.deadline && correctionReward.points && !correctionReward.issuedTo)
  const hold = editor.mode === 'extend' || editor.mode === 'release'
  const pricedActivity = growing ? editor.activity : selected
  const effectiveKind = pricedActivity?.kind ?? kind
  const prospectiveCount = divers.length + (pricedActivity ? occupiedPlaces(pricedActivity) : 0)
  const joinFee = prospectiveTierMinor(pricedActivity?.courseTiersMinor ?? null, prospectiveCount)
  const prospectiveFee = joinFee == null ? undefined : (joinFee / 100).toFixed(2)
  const joinable = data.activities.filter((a) => {
    const occupied = occupiedPlaces(a)
    return occupied > 0 && occupied < a.capacity && !(byOrganiser && a.attendanceRecorded)
  })
  useEffect(() => {
    if (result) alert.current?.focus()
  }, [result])
  function datesChanged() {
    setInstructorRevision((n) => n + 1)
    setShopRevision((n) => n + 1)
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    form.set('mode', selected ? 'join' : editor.mode)
    if (booking || growing) {
      const names = form.getAll('participantName'),
        emails = form.getAll('participantEmail'),
        prices = form.getAll('participantPrice'),
        deposits = form.getAll('participantDeposit')
      const addresses = emails.map((address) => String(address).trim().toLowerCase()).filter(Boolean)
      if (new Set(addresses).size !== addresses.length) {
        setResult({ status: 'invalid', field: 'duplicateEmail' })
        return
      }
      form.set(
        'participants',
        JSON.stringify(
          names.map((name, i) => ({ name, email: emails[i], price: prices[i], deposit: deposits[i] ?? '' })),
        ),
      )
      form.set('tiers', JSON.stringify(form.getAll('tier')))
      for (const key of ['participantName', 'participantEmail', 'participantPrice', 'participantDeposit', 'tier'])
        form.delete(key)
      if (source) {
        form.set('sourceInquiryId', source.id)
        form.set('intakeChannel', 'website')
      }
      if (selected) {
        form.set('activityId', selected.id)
        form.set('expectedVersion', String(selected.version))
      }
    }
    if (editor.mode !== 'create') {
      form.set('action', editor.mode)
      if (editor.mode === 'remove') form.set('placeId', editor.place.id)
      if (editor.mode === 'correct') form.set('participantId', editor.diver.id)
      form.set('activityId', editor.activity.id)
      form.set('partyId', editor.party.id)
      form.set('expectedVersion', String(hold ? editor.party.version : editor.activity.version))
      if (hold) form.set('expectedActivityVersion', String(editor.activity.version))
    }
    const payload = JSON.stringify(Array.from(form.entries()))
    if (intent.current.payload !== payload) intent.current = { payload, key: crypto.randomUUID() }
    form.set('mutationKey', intent.current.key)
    setPending(true)
    setResult(null)
    try {
      const action =
        booking || editor.mode === 'reschedule' ? saveTiomanBooking : hold ? changeTiomanHold : manageTiomanRoster
      const response = await action(form)
      if (response.status === 'saved') {
        onSave()
        router.refresh()
      } else {
        setResult(response)
        if (response.status === 'stale' || response.status === 'converted') router.refresh()
      }
    } catch {
      setResult('failed')
    } finally {
      setPending(false)
    }
  }
  return (
    <form className="booking-form portal-form tioman-form" onSubmit={submit}>
      {result && (
        <p role="alert" tabIndex={-1} className="portal-warning span-2" ref={alert}>
          {notice(result, t)}
        </p>
      )}
      {activity && (
        <p className="portal-dialog-context span-2">
          {activityLine(activity, t)}
          {editor.mode !== 'create' && editor.mode !== 'reschedule' && ' · ' + editor.party.organiserName}
        </p>
      )}
      {booking && (
        <>
          {source ? (
            <p className="portal-dialog-context span-2">
              {t('Website enquiry', '网站咨询')} · {source.name}
              {source.preferredDates && ' · ' + t('Requested dates', '意向日期') + ' ' + source.preferredDates}
              {source.groupSize && ' · ' + t('Group size', '人数') + ' ' + source.groupSize}
              {source.certification && ' · ' + t('Certification level', '认证级别') + ' ' + source.certification}
            </p>
          ) : (
            <label>
              {t('Booking source', '预订来源')}
              <select name="intakeChannel" defaultValue="whatsapp">
                {Object.entries(channelLabels)
                  .filter(([k]) => k !== 'website')
                  .map(([k, label]) => (
                    <option key={k} value={k}>
                      {t(...label)}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <label>
            {t('Organiser', '联系人')}
            <input name="organiserName" defaultValue={source?.name} required maxLength={200} />
          </label>
          <label>
            {t('Contact email', '联系邮箱')}
            <input name="organiserEmail" type="email" defaultValue={source?.email} maxLength={254} />
          </label>
          <label>
            {t('Organiser’s WhatsApp (with country code)', '联系人 WhatsApp 号码（含国家代码）')}
            <input
              type="tel"
              name="organiserPhone"
              required
              placeholder="+60…"
              defaultValue={source?.whatsapp ?? ''}
              maxLength={60}
            />
          </label>
          {joinable.length > 0 && (
            <label className="span-2">
              {t('Class', '班次')}
              <select
                aria-label={t('Class', '班次')}
                value={selected?.id ?? ''}
                onChange={(e) => setSelected(joinable.find((a) => a.id === e.target.value) ?? null)}
              >
                <option value="">{t('Create a separate activity', '单独安排活动')}</option>
                {joinable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {t('Join', '加入')} · {activityLine(a, t)} ·{' '}
                    {data.instructors.find((i) => i.id === a.instructorId)?.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!selected && (
            <>
              <label>
                {t('Activity', '活动')}
                <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as TiomanKind)}>
                  {Object.entries(kindLabels).map(([k, label]) => (
                    <option key={k} value={k}>
                      {t(...label)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('Confirmed capacity', '已确认名额')}
                <input
                  name="capacity"
                  type="number"
                  min="1"
                  max="1000"
                  required
                  defaultValue={source?.groupSize ?? 1}
                  onChange={() => setShopRevision((n) => n + 1)}
                />
              </label>
              <Check name="privateGroup" initial>
                {t('Private group', '私人团组')}
              </Check>
            </>
          )}
          {selected && (
            <>
              <Check key={selected.id + shopRevision} name="extraSpace" required>
                {t('The shop confirmed the extra places.', '潜店已确认可增加名额。')}
              </Check>
              {selected.privateGroup && (
                <Check key={selected.id + '-consent' + shopRevision} name="privateConsent" required>
                  {t('The private group agreed to share this class.', '私人团组已同意合班。')}
                </Check>
              )}
            </>
          )}
        </>
      )}
      {(booking || editor.mode === 'reschedule') && !selected && (
        <>
          {activity?.attendanceRecorded && (
            <p className="span-2">
              {t(
                'Attendance is recorded for this class. Arrange later dates as an individual return visit.',
                '此班次已有出席记录，后续日期请通过个人返访安排。',
              )}
            </p>
          )}
          <label>
            {t('Agreed start date', '商定开始日期')}
            <input
              type="date"
              name="startDay"
              readOnly={activity?.attendanceRecorded}
              defaultValue={activity?.startDay}
              required
              onChange={datesChanged}
            />
          </label>
          <label>
            {t('Agreed end date', '商定结束日期')}
            <input
              type="date"
              name="endDay"
              readOnly={activity?.attendanceRecorded}
              defaultValue={activity?.endDay}
              required
              onChange={datesChanged}
            />
          </label>
          <label>
            {t('Instructor', '教练')}
            <select
              name="instructorId"
              disabled={activity?.attendanceRecorded}
              value={instructor}
              onChange={(e) => {
                setInstructor(e.target.value)
                setInstructorRevision((n) => n + 1)
              }}
            >
              {data.instructors.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
              {instructor === 'new' && <option value="new">{t('New instructor', '新教练')}</option>}
            </select>
          </label>
          {activity?.attendanceRecorded && <input type="hidden" name="instructorId" value={activity.instructorId} />}
          {!activity?.attendanceRecorded && (
            <button
              type="button"
              className="btn btn-secondary btn-compact tioman-add-instructor"
              onClick={() => {
                setInstructor(instructor === 'new' ? (data.instructors.find((i) => i.isIris)?.id ?? '') : 'new')
                setInstructorRevision((n) => n + 1)
              }}
            >
              {instructor === 'new' ? t('Use existing instructor', '使用已有教练') : t('Add instructor', '新增教练')}
            </button>
          )}
          {instructor === 'new' && (
            <label>
              {t('Instructor name', '教练姓名')}
              <input
                name="delegateName"
                maxLength={200}
                required
                onChange={() => setInstructorRevision((n) => n + 1)}
              />
            </label>
          )}
          <label>
            {t('Dive shop', '潜店')}
            <input
              name="shop"
              readOnly={activity?.attendanceRecorded}
              defaultValue={activity?.shop}
              maxLength={200}
              required
              onChange={() => setShopRevision((n) => n + 1)}
            />
          </label>
          {activity && (
            <label>
              {t('Confirmed capacity', '已确认名额')}
              <input
                name="capacity"
                type="number"
                min="1"
                max="1000"
                required
                defaultValue={activity.capacity}
                onChange={() => setShopRevision((n) => n + 1)}
              />
            </label>
          )}
          <Check name="instructorConfirmed" key={'instructor' + instructorRevision} required>
            {t('The named instructor confirmed these dates.', '教练已确认该日期安排。')}
          </Check>
          <Check name="shopConfirmed" key={'shop' + shopRevision} required>
            {t('The shop confirmed space for these dates.', '潜店已确认该日期有名额。')}
          </Check>
          {editor.mode === 'reschedule' && (
            <p className="portal-hint span-2">
              {t(
                'Changes apply to every party in this class. Changing the dates or shop clears their holds and deadlines.',
                '更改将应用到本班全部团组。更改日期或潜店后，各组的名额保留及期限将清除。',
              )}
            </p>
          )}
        </>
      )}
      {(booking || growing) && (
        <>
          {booking && data.manageRosters && (
            <label className="span-2">
              {t('Who will fill in the roster?', '由谁填写名单？')}
              <select name="entryMode" value={entryMode} onChange={(e) => {
                setEntryMode(e.target.value)
                if (e.target.value === 'organiser' && selected?.attendanceRecorded) setSelected(null)
              }}>
                <option value="manual">{t('I’ll enter the divers', '我来填写潜水员资料')}</option>
                <option value="organiser">{t('Send the organiser a private link', '发专用链接给联系人填写')}</option>
              </select>
            </label>
          )}
          {byOrganiser && (
            <p className="portal-hint span-2">
              {growing
                ? t(
                    'A new link will include the whole group. Previously submitted divers stay on the roster.',
                    '新链接将包含整组名单，并保留已提交的潜水员资料。',
                  )
                : t(
                    'Add one place per diver. You can leave names and emails for the organiser.',
                    '为每位潜水员添加一个名额。姓名和邮箱可留给联系人填写。',
                  )}
            </p>
          )}
          {booking && !selected && courseTierDefaults[kind] && (
            <details className="span-2" key={kind}>
              <summary>{t('Agreed course rates by group size', '按人数商定的课程价格')}</summary>
              {courseTierDefaults[kind]!.map((rate, i) => (
                <label key={i}>
                  {t('Group size', '人数')} {i + 1} · RM
                  <input name="tier" type="number" min=".01" step=".01" defaultValue={rate} required />
                </label>
              ))}
            </details>
          )}
          {divers.map((d, index) => {
            const price = prospectiveFee ?? d.price
            const half =
              price && Number(price) > 0 ? (Math.ceil(Math.round(Number(price) * 100) / 2) / 100).toFixed(2) : ''
            return (
              <fieldset className="tioman-diver span-2" key={d.id}>
                <legend>
                  {byOrganiser ? t('Place', '名额') : t('Diver', '潜水员')} {index + 1}
                </legend>
                <label>
                  {t('Participant name', '参与者姓名')}
                  <input name="participantName" required={!byOrganiser} maxLength={200} />
                </label>
                <label>
                  {t('Diver’s own email', '潜水员本人邮箱')}
                  <input name="participantEmail" type="email" required={!byOrganiser} maxLength={254} />
                </label>
                <label>
                  {t('Quoted fee (RM)', '报价（RM）')}
                  <input
                    name="participantPrice"
                    type="number"
                    min=".01"
                    step=".01"
                    required
                    value={price}
                    readOnly={prospectiveFee !== undefined}
                    onChange={(e) =>
                      setDivers((rows) => rows.map((r) => (r.id === d.id ? { ...r, price: e.target.value } : r)))
                    }
                  />
                </label>
                {effectiveKind === 'fun_dive' ? (
                  <label>
                    {t('Deposit (RM)', '订金（RM）')}
                    <input
                      name="participantDeposit"
                      type="number"
                      min="0"
                      step=".01"
                      max={price || undefined}
                      placeholder={half}
                    />
                  </label>
                ) : (
                  <p>
                    {t('50% deposit', '50% 订金')}
                    {half && ' · RM ' + half}
                  </p>
                )}
                {divers.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() => {
                      setDivers((rows) => rows.filter((r) => r.id !== d.id))
                      setShopRevision((n) => n + 1)
                    }}
                  >
                    {byOrganiser ? t('Remove place', '移除名额') : t('Remove diver', '移除此人')}
                  </button>
                )}
              </fieldset>
            )
          })}
          <div className="span-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                const id = nextDiver.current++
                setShopRevision((n) => n + 1)
                setDivers((rows) => [...rows, { id, price: '' }])
              }}
            >
              {byOrganiser ? t('Add another place', '再加一个名额') : t('Add diver', '添加潜水员')}
            </button>
          </div>
          <p className="portal-hint span-2">
            {t(
              'The default deposit is half the fee, rounded up to the next sen when needed.',
              '默认订金为费用的一半，如有不足一仙的零数则向上取整。',
            )}
          </p>
          <label>
            {t('Agreed deposit deadline', '商定的订金期限')}
            <input
              name="deadline"
              type="date"
              min={data.today}
              required
              onChange={() => setDeadlineRevision((n) => n + 1)}
            />
          </label>
          {growing &&
            editor.activity.privateGroup &&
            editor.activity.parties.some(
              (p) => p.holdStatus !== 'released' && (p.rosterId ?? p.id) !== (editor.party.rosterId ?? editor.party.id),
            ) && (
              <Check name="privateConsent" key={'grow-consent' + shopRevision} required>
                {t('The private group agreed to share this class.', '私人团组已同意合班。')}
              </Check>
            )}
          <Check
            required={byOrganiser}
            name={growing ? 'extraSpace' : 'shopHoldGranted'}
            key={'grant' + shopRevision + '-' + deadlineRevision + (selected?.id ?? '')}
          >
            {t('The shop will hold these places until the deadline.', '潜店同意保留名额至该期限。')}
          </Check>
        </>
      )}
      {editor.mode === 'rotate' && (
        <p className="portal-hint span-2">
          {t(
            'The current link will close. Share the new link with the organiser.',
            '原链接将关闭。请将新链接发给联系人。',
          )}
        </p>
      )}
      {editor.mode === 'remove' && (
        <p className="portal-hint span-2">
          {editor.place.name && <strong>{editor.place.name} · </strong>}
          {t(
            'Release this unsubmitted place? The current roster link will close.',
            '确定释放这个尚未提交的名额吗？原名单链接将关闭。',
          )}
        </p>
      )}
      {editor.mode === 'correct' && (
        <>
          <label>
            {t('Participant name', '参与者姓名')}
            <input name="name" required maxLength={200} defaultValue={editor.diver.name} />
          </label>
          <label>
            {t('Diver’s own email', '潜水员本人邮箱')}
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              defaultValue={editor.diver.email ?? ''}
              readOnly={correctEmailUnderPoints}
            />
          </label>
          {correctEmailUnderPoints && (
            <p className="portal-hint span-2">
              {t(
                'Review email corrections under this diver’s points details.',
                '请在该潜水员的积分详情中核对邮箱更正。',
              )}
            </p>
          )}
        </>
      )}
      {editor.mode === 'extend' && (
        <>
          <label>
            {t('New hold deadline', '新的保留期限')}
            <input
              name="deadline"
              type="date"
              required
              min={data.today}
              onChange={() => setDeadlineRevision((n) => n + 1)}
            />
          </label>
          <Check name="shopHoldConfirmed" key={deadlineRevision} required>
            {t('The shop confirmed this hold and deadline.', '潜店已确认保留名额及期限。')}
          </Check>
        </>
      )}
      {hold && (
        <p className="portal-trip-facts span-2">
          {t('Places in this hold', '本次保留名额')} ·{' '}
          {editor.party.pendingPlaces.length + editor.party.participants.length}
          {editor.party.holdDeadline && ' · ' + t('Deadline', '截止日期') + ' ' + editor.party.holdDeadline}
          {editor.party.participants.length > 0 &&
            ' · ' + editor.party.participants.map((diver) => diver.name).join(', ')}
        </p>
      )}
      {editor.mode === 'release' && (
        <p className="portal-hint span-2">
          {t(
            'Release the places in this hold? A later payment will require a fresh availability check.',
            '确定释放本次保留的名额吗？后续收款前需重新确认名额。',
          )}
        </p>
      )}
      <div className="portal-dialog-actions span-2">
        <button type="button" className="btn btn-secondary" onClick={close} disabled={pending}>
          {t('Cancel', '取消')}
        </button>
        <button
          className={
            'btn ' + (editor.mode === 'release' || editor.mode === 'remove' ? 'btn-danger-solid' : 'btn-primary')
          }
          disabled={
            pending || (result !== null && result !== 'failed' && ['stale', 'converted'].includes(result.status))
          }
        >
          {pending
            ? t('Saving…', '保存中…')
            : booking
              ? t('Save booking', '保存预订')
              : ['grow', 'rotate', 'remove', 'release'].includes(editor.mode)
                ? title(editor, t)
                : t('Save changes', '保存更改')}
        </button>
      </div>
    </form>
  )
}
