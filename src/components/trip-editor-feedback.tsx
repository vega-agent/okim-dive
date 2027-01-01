'use client'
import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react'
import type { updateTripSettings, updateTripContent, setLaunchState } from '@/lib/trip-actions'
import { isTripReadOnly, type SerializedTrip } from '@/lib/trip-display'
import { useLocale } from '@/lib/use-locale'

type Edit = typeof updateTripSettings | typeof updateTripContent | typeof setLaunchState
type Issue = Awaited<ReturnType<Edit>> | { status: 'error' }

export function useTripEdit(trip: SerializedTrip) {
  const [issue, setIssue] = useState<Issue>()
  const [pending, startTransition] = useTransition()
  // A resolved React form action resets uncontrolled fields even when validation failed.
  // Let the editor's revision key reset them only when the saved data changes.
  const submit = (action: Edit, close?: () => void) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending || isTripReadOnly(trip)) return
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter)
    data.set('expectedUpdatedAt', trip.updatedAt)
    close?.()
    startTransition(async () => {
      try { setIssue(await action(data)) }
      catch { setIssue({ status: 'error' }) }
    })
  }
  return { issue, pending, submit, feedback: <Feedback trip={trip} issue={issue} /> }
}

function Feedback({ trip, issue }: { trip: SerializedTrip; issue: Issue }) {
  const locale = useLocale()
  const t = (en: string, zh: string) => locale === 'zh' ? zh : en
  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (issue && notice.current) {
      notice.current.focus({ preventScroll: true })
      notice.current.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  }, [issue])
  const readOnlyText = t('This trip is read-only. Duplicate it in Trips to plan another departure.', '此行程仅供查看。如要安排新行程，请在行程列表中复制。')
  if (isTripReadOnly(trip)) return <p className="portal-hint" role="status">{readOnlyText}</p>
  if (!issue) return null
  return <div className="portal-warning" role="alert" tabIndex={-1} ref={notice}>
    {issue.status === 'blocked' ? <>
      {issue.reason === 'date_order' ? t('Changes weren’t saved.', '更改未保存。') : trip.published
        ? t('Changes weren’t saved. Complete these fields or choose Unpublish in Settings.', '更改未保存。请补全以下内容，或在设置中选择“取消发布”。')
        : t('Complete these fields before publishing.', '请先补全以下内容再发布。')}
      <ul>{issue.blockers.map(b => <li key={b.en}>{t(b.en, b.zh)}</li>)}</ul>
    </> : issue.status === 'tioman_enquiry' ?
      <a className="text-link" href="/portal">{t('Open Actions and choose New Tioman booking.', '前往待办事项，选择“新增刁曼岛预订”。')}</a>
    : issue.status === 'conflict' ? <>
      {issue.conflicts.some(c => c.kind === 'activity')
        ? t('Iris already has a commitment on these dates. Choose different dates or reassign the Tioman instructor.', 'Iris 在这些日期已有安排。请选择其他日期，或更换刁曼岛活动的教练。')
        : t('Iris already has a trip on these dates. Choose different dates.', 'Iris 在这些日期已有行程，请选择其他日期。')}
      <ul>{issue.conflicts.map(c => <li key={c.kind+c.id}>
        {c.kind === 'trip' ? t('Scheduled trip','定期行程') : t('Tioman activity','刁曼岛活动')} · {c.startDay}{c.endDay !== c.startDay && ' – ' + c.endDay}
      </li>)}</ul>
    </> : issue.status === 'stale' ? t('This trip has changed. Copy any edits you want to keep, then reload and review the latest version.', '行程资料已更新。请先复制要保留的修改，再重新加载页面，核对最新内容。')
      : issue.status === 'dates_required' ? t('Enter both departure and return dates.', '请填写出发日期和返回日期。')
      : issue.status === 'finished' ? readOnlyText
      : t('Could not confirm the save. Check your entries and reload before trying again.', '无法确认是否已保存。请核对填写的内容，重新加载后再试。')}
  </div>
}
