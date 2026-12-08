'use client'

import { useEffect, useState } from 'react'
import PortalDialog from './portal-dialog'
import AwardPointsDialog from './award-points-dialog'
import {
  changePortalInvite,
  createPortalInvite,
  readJoinedDivers,
  readPortalDivers,
} from '@/lib/registration-portal-actions'
import { useLocale } from '@/lib/use-locale'

export type RosterInvite = { source: 'participant' | 'booking'; id: string; email: string }
type Directory = Awaited<ReturnType<typeof readPortalDivers>>
type Invitation = Directory['invites'][number]
type Dialog = 'create' | 'close' | 'members' | null

export default function PortalDivers({ roster }: { roster: RosterInvite | null }) {
  const locale = useLocale()
  const t = (en: string, zh: string) => (locale === 'zh' ? zh : en)
  const [data, setData] = useState<Directory | null>(null)
  const [diverPage, setDiverPage] = useState(0)
  const [invitePage, setInvitePage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState<Dialog>(roster ? 'create' : null)
  const [source, setSource] = useState(roster)
  const [personal, setPersonal] = useState(true)
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [selected, setSelected] = useState<Invitation | null>(null)
  const [joined, setJoined] = useState<Awaited<ReturnType<typeof readJoinedDivers>> | null>(null)
  const [joinedPage, setJoinedPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [copied, setCopied] = useState('')
  const [manual, setManual] = useState('')
  useEffect(() => {
    let active = true
    readPortalDivers(diverPage, invitePage)
      .then((result) => {
        if (active) setData(result)
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [diverPage, invitePage, revision])
  useEffect(() => {
    if (dialog !== 'members' || !selected) return
    let active = true
    readJoinedDivers(selected.id, joinedPage)
      .then((value) => {
        if (active) setJoined(value)
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [dialog, selected, joinedPage])
  function create() {
    setSource(null)
    setError(false)
    setKey(crypto.randomUUID())
    setPersonal(true)
    setDialog('create')
  }
  async function save(fn: () => Promise<string>) {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      await fn()
      setDialog(null)
      setInvitePage(0)
      setRevision((r) => r + 1)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const btn = 'btn btn-secondary btn-compact'
  function pages(page: number, more: boolean, change: (n: number) => void) {
    return (
      <div className="portal-row-buttons">
        {page > 0 && (
          <button className={btn} onClick={() => change(page - 1)}>
            {t('Previous', '上一页')}
          </button>
        )}
        {more && (
          <button className={btn} onClick={() => change(page + 1)}>
            {t('Next', '下一页')}
          </button>
        )}
      </div>
    )
  }
  const labels: Record<string, string> = {
    open: t('Open', '开放中'),
    replaced: t('Replaced', '已重新创建'),
    expired: t('Expired', '已过期'),
    closed: t('Closed', '已关闭'),
    full: t('Full', '已满'),
  }
  const errorText = t(
    'Could not complete this action. Check the details and try again.',
    '操作未完成，请核对资料后重试。',
  )
  const malaysiaTime = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const dateTime = (at: string) => malaysiaTime.format(new Date(at)) + ' ' + t('Malaysia time', '马来西亚时间')
  return (
    <div id="divers" className="portal-divers">
      <div className="portal-row-buttons">
        <button className="btn btn-primary" onClick={create}>
          {t('Create invitation', '创建邀请')}
        </button>
        <AwardPointsDialog locale={locale} />
      </div>
      {error && !dialog && (
        <p role="alert">
          {errorText}{' '}
          <button
            onClick={() => {
              setError(false)
              setRevision((r) => r + 1)
            }}
          >
            {t('Retry', '重试')}
          </button>
        </p>
      )}
      <section className="portal-card">
        <h2>{t('Diver directory', '潜水员名录')}</h2>
        {data && !data.divers.length && <p>{t('No divers yet.', '暂无潜水员。')}</p>}
        <ul className="portal-list">
          {data?.divers.map((diver) => (
            <li key={diver.id} className="portal-directory-row">
              <div>
                <strong>{diver.name || t('Name pending', '待填姓名')}</strong> ·{' '}
                {diver.member ? t('Member', '会员') : t('Guest', '访客')}
              </div>
              <div>
                {diver.email || t('No individual email recorded', '未记录个人邮箱')}
                {diver.shared && ' · ' + t('Shared roster email', '名单中多人共用此邮箱')}
              </div>
              {!diver.member && (
                <>
                  {diver.claims.length ? (
                    diver.claims.map((claim) => (
                      <div key={claim.deadline} className="portal-booking-meta">
                        {claim.expired
                          ? t('Points claim expired', '积分领取已截止')
                          : t('Claim points by', '积分领取截止时间')}{' '}
                        · {dateTime(claim.deadline)}
                      </div>
                    ))
                  ) : (
                    <div className="portal-booking-meta">{t('No points claim deadline', '暂无积分领取期限')}</div>
                  )}
                  <div className="portal-booking-meta">
                    {diver.invitation ? (
                      <>
                        {diver.invitation.state === 'closed'
                          ? t('Personal invitation closed', '个人邀请已关闭')
                          : diver.invitation.state === 'expired'
                            ? t('Personal invitation expired', '个人邀请已过期')
                            : t('Personal invitation expires', '个人邀请到期时间')}{' '}
                        · {dateTime(diver.invitation.at)}
                      </>
                    ) : (
                      t('No personal invitation linked', '暂无关联的个人邀请')
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        {data && pages(diverPage, data.moreDivers, setDiverPage)}
      </section>
      <section className="portal-card">
        <h2>{t('Invitations', '邀请')}</h2>
        {data && !data.invites.length && <p>{t('No invitations yet.', '暂无邀请。')}</p>}
        {data?.invites.map((i) => {
          const message =
            t('I’d like to invite you to join My Okim. — Iris', '邀请你加入 My Okim。— Iris') + '\n' + i.url
          return (
            <article className="portal-booking-compact" key={i.id}>
              <h3>{i.email || t('Shareable link', '分享链接')}</h3>
              <p>
                {labels[i.status]} · {i.used} / {i.cap} {t('used', '已用')} · {t('Expires', '到期时间')}{' '}
                {dateTime(i.expires)}
              </p>
              <div className="portal-row-buttons">
                {i.status === 'open' && (
                  <>
                    <a
                      href={'https://wa.me/?text=' + encodeURIComponent(message)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-compact"
                    >
                      {t('Share to WhatsApp', '分享到 WhatsApp')}
                    </a>
                    <button
                      className={btn}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(i.url)
                          setCopied(i.id)
                        } catch {
                          setManual(i.id)
                        }
                      }}
                    >
                      {copied === i.id ? t('Copied', '已复制') : t('Copy link', '复制链接')}
                    </button>
                    <button
                      className={btn}
                      onClick={() => {
                        setSelected(i)
                        setDialog('close')
                      }}
                    >
                      {t('Close invitation', '关闭邀请')}
                    </button>
                  </>
                )}
                {i.status === 'expired' && i.email && (
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => save(() => changePortalInvite(i.id, 'replace'))}
                  >
                    {t('Replace invitation', '重新创建邀请')}
                  </button>
                )}
                <button
                  className={btn}
                  onClick={() => {
                    setSelected(i)
                    setJoined(null)
                    setJoinedPage(0)
                    setDialog('members')
                  }}
                >
                  {t('View members', '查看加入者')}
                </button>
              </div>
              {manual === i.id && (
                <label>
                  {t('Select and copy this link', '请选择并复制链接')}
                  <input readOnly value={i.url} onFocus={(e) => e.target.select()} />
                </label>
              )}
            </article>
          )
        })}
        {data && pages(invitePage, data.moreInvites, setInvitePage)}
      </section>
      <PortalDialog
        open={dialog !== null}
        pending={busy}
        onClose={() => setDialog(null)}
        closeLabel={t('Close', '关闭')}
        title={
          dialog === 'members'
            ? t('Members who joined', '通过此链接加入的会员')
            : dialog === 'close'
              ? t('Close this invitation?', '关闭此邀请？')
              : t('Create invitation', '创建邀请')
        }
      >
        {dialog === 'create' && (
          <form
            key={key}
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              void save(() => createPortalInvite(form))
            }}
          >
            <input type="hidden" name="key" value={key} />
            {source && (
              <>
                <input type="hidden" name="source" value={source.source} />
                <input type="hidden" name="sourceId" value={source.id} />
              </>
            )}
            <label>
              <input
                type="radio"
                name="kind"
                value="personal"
                checked={personal}
                onChange={() => setPersonal(true)}
              />
              {t('Personal invitation', '个人邀请')}
            </label>
            {!source && (
              <label>
                <input
                  type="radio"
                  name="kind"
                  value="shareable"
                  checked={!personal}
                  onChange={() => setPersonal(false)}
                />
                {t('Shareable link', '分享链接')}
              </label>
            )}
            <div className="form-group">
              {personal ? (
                <label>
                  {t('Diver’s email', '潜水员邮箱')}
                  <input
                    type="email"
                    name="email"
                    defaultValue={source?.email ?? ''}
                    readOnly={!!source?.email}
                    required
                  />
                </label>
              ) : (
                <label>
                  {t('Membership places', '会员名额')}
                  <input type="number" name="cap" min="1" step="1" defaultValue="1" required />
                </label>
              )}
            </div>
            <p>{t('Valid for 7 days.', '有效期为 7 天。')}</p>
            <button className="btn btn-primary" disabled={busy}>
              {t('Create', '创建')}
            </button>
          </form>
        )}
        {dialog === 'close' && selected && (
          <>
            <p>{t('Pending registrations will need a new link.', '尚未完成注册的潜水员将需要新链接。')}</p>
            <button
              className="btn btn-danger-solid"
              disabled={busy}
              onClick={() => save(() => changePortalInvite(selected.id, 'close'))}
            >
              {t('Close invitation', '关闭邀请')}
            </button>
          </>
        )}
        {dialog === 'members' && joined && (
          <>
            <ul>
              {joined.members.map((m) => (
                <li key={m.email}>
                  {m.name} · {m.email}
                </li>
              ))}
            </ul>
            {!joined.members.length && (
              <p>{t('No members have joined through this invitation yet.', '尚无会员通过此邀请加入。')}</p>
            )}
            {pages(joinedPage, joined.more, setJoinedPage)}
          </>
        )}
        {dialog && error && <p role="alert">{errorText}</p>}
      </PortalDialog>
    </div>
  )
}
