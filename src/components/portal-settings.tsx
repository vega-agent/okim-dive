'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useLocale } from '@/lib/use-locale'
import type { instructorAccess } from '@/lib/instructor-access'
import { updateInstructorAccess, updateSettings } from '@/lib/trip-actions'
import CardHelp from '@/components/portal-card-help'
import TranslateButton from '@/components/translate-button'

export type PortalSettingsData = {
  pointsRules: { earnRmPerPoint: number; redeemPointsPerRm: number; welcomeExpiryMonths: number; expiryMonths: number; capPct: number }
  welcomePoints: { openWater: number | null; advancedOpenWater: number | null }
  publicWhatsApp: string
  defaultRmRate: number
  instructorAccess: ReturnType<typeof instructorAccess>
  paymentInstructions: { en: string; zh: string; sample: boolean }
}

function InstructorAccess({ access }: { access: PortalSettingsData['instructorAccess'] }) {
  const locale = useLocale()
  const t = (en: string, zh: string) => locale === 'zh' ? zh : en
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof updateInstructorAccess>>['status'] | 'failed' | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (status && !pending) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [pending, status])
  // Another settings form can refresh the page while an edit is in progress.
  // The draft keeps the revision it started from until saved or rejected as stale.
  const [draft, setDraft] = useState<{ emails: string; revision: string } | null>(null)
  const errors = {
    invalid: t('Enter a valid email address on each line.', '请检查邮箱格式，每行填写一个有效的邮箱地址。'),
    selfLockout: t('Keep your own email on this list to retain access.', '请保留自己的邮箱，否则你将无法进入工作台。'),
    stale: t('The list changed elsewhere. Review the latest list and make your changes again.', '名单已在其他地方更新。请核对最新名单后重新修改。'),
    failed: t('Couldn’t confirm the save. Refresh the page and sign in again if needed.', '无法确认是否已保存。请刷新页面，必要时重新登录。'),
  }
  const error = status && status !== 'saved' ? errors[status] : null
  const invalid = status === 'invalid' || status === 'selfLockout'
  return <form className="booking-form portal-form instructor-access" method="post" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setStatus(null)
    startTransition(async () => {
      try {
        const result = await updateInstructorAccess(form)
        if (result.status === 'stale') router.refresh()
        if (result.status === 'saved' || result.status === 'stale') setDraft(null)
        setStatus(result.status)
      } catch {
        setStatus('failed')
      }
    })
  }}>
    <h3 className="span-2">{t('Instructor access', '教练工作台权限')}</h3>
    <p className="portal-hint span-2">{t('Verified instructors on either list can view diver details, manage bookings and record payments and refunds.', '任一名单上的教练验证邮箱后，均可查看潜水员资料、管理预订及登记收款和退款。')}</p>
    <div className="span-2">
      <h4>{t('Site administrator’s list (read-only)', '网站管理员设置（只读）')}</h4>
      {access.deployment.length ? <ul>
        {access.deployment.map(email => <li key={email}>{email}
          {access.overlap.includes(email) && <span> · {t('On both lists', '两份名单中都有')}</span>}
        </li>)}
      </ul> : <p>{t('No addresses', '暂无邮箱')}</p>}
    </div>
    <input type="hidden" name="revision" value={draft?.revision ?? access.revision} />
    <label className="span-2">{t('Portal list (one email per line)', '工作台名单（每行一个邮箱）')}
      <textarea name="emails" rows={3} readOnly={pending} autoCapitalize="none" spellCheck={false}
        aria-invalid={invalid} aria-describedby={error ? 'access-help access-error' : 'access-help'}
        value={draft?.emails ?? access.stored.join('\n')}
        onChange={event => {
          setDraft({ emails: event.target.value, revision: draft?.revision ?? access.revision })
          setStatus(null)
        }} />
    </label>
    <p className="portal-hint span-2" id="access-help">{t('Only clear this list if your email is on the site administrator’s list. Access ends on the next portal request once an address is off both lists.', '仅当网站管理员设置的名单中已有你的邮箱时，才可清空工作台名单。邮箱从两份名单中移除后，下次访问工作台时权限即失效。')}</p>
    <div className="span-2 access-feedback" ref={feedback}>
      {error && <p id="access-error" role="alert">{error}</p>}
      {status === 'saved' && <p role="status">{t('Portal list saved.', '工作台名单已保存。')}</p>}
      <button className="btn btn-secondary" disabled={pending}>{pending ? t('Saving…', '保存中…') : t('Save portal list', '保存工作台名单')}</button>
    </div>
  </form>
}

export default function PortalSettings({ data }: { data: PortalSettingsData }) {
  const locale = useLocale()
  const t = (en: string, zh: string) => locale === 'zh' ? zh : en
  const [rmPerPoint, setRmPerPoint] = useState(String(data.pointsRules.earnRmPerPoint))
  const [pointsPerRm, setPointsPerRm] = useState(String(data.pointsRules.redeemPointsPerRm))
  const instructionsEn = useRef<HTMLTextAreaElement>(null)
  const instructionsZh = useRef<HTMLTextAreaElement>(null)

  return <section id="settings" className="portal-card portal-finance">
    <div className="portal-card-head">
      <h2>{t('Settings', '设置')}</h2>
      <CardHelp id="settings-help" label={t('Help: settings', '帮助：设置')}>
        <p>{t('Runtime settings live in the database, never in the code repository.', '运行时设置保存在数据库中，绝不写入代码仓库。')}</p>
        <ol>
          <li>{t('Spending earns points at the rate in effect when the diver completes the activity. Later refunds use that same rate.', '消费积分按潜水员完成活动时的比例计算。之后如有退款，仍按该比例扣回积分。')}</li>
          <li>{t('The redemption rate applies when points are used. Each completed redemption keeps its recorded discount.', '抵扣时按当时的积分比例计算，已完成的抵扣保留原金额。')}</li>
          <li>{t('The default RM rate pre-fills new trips; each trip keeps its own rate.', '默认 RM 汇率用于新行程的预填；每个行程保留自己的汇率。')}</li>
          <li>{t('Payment instructions stay labelled Sample until Iris confirms them. Bank details are never committed to the repository.', '付款说明在 Iris 确认前始终标注为示例。银行资料绝不提交到代码仓库。')}</li>
        </ol>
      </CardHelp>
    </div>

    <form action={updateSettings} className="booking-form portal-form">
      <h3 className="span-2">{t('Okim Points rules', 'Okim 积分规则')}</h3>
      <input type="hidden" name="key" value="points_rules" />
      <div className="portal-field">
        <label>{t('RM spent to earn 1 point', '赚取 1 积分所需消费金额（RM）')}
          <input name="earnRmPerPoint" type="number" inputMode="decimal" min="0.01" step="0.01" required
            aria-describedby={Number(rmPerPoint) > 0 ? 'earning-rate-example' : undefined}
            value={rmPerPoint} onChange={event => setRmPerPoint(event.currentTarget.value)} />
        </label>
        {Number(rmPerPoint) > 0 && <small id="earning-rate-example">
          {t(`Every RM${rmPerPoint} spent earns 1 point.`, `每消费满 RM${rmPerPoint} 可获 1 积分。`)}
        </small>}
      </div>
      <div className="portal-field">
        <label>{t('Points to redeem RM1', '抵扣 RM1 所需积分')}
          <input name="redeemPointsPerRm" type="number" step="any" min="0" required
            aria-describedby={Number(pointsPerRm) > 0 ? 'redemption-rate-example' : undefined}
            value={pointsPerRm}
            onChange={event => {
              const input = event.currentTarget
              input.setCustomValidity(input.valueAsNumber <= 0 ? t('Enter a number greater than zero.', '请输入大于零的数值。') : '')
              setPointsPerRm(input.value)
            }} />
        </label>
        {Number(pointsPerRm) > 0 && <small id="redemption-rate-example">
          {pointsPerRm}{t(' points = RM1', ' 积分 = RM1')}
        </small>}
      </div>
      <label>{t('Redemption cap (% of price)', '抵扣上限（价格百分比）')}<input name="capPct" type="number" min="1" max="20" step="1" required defaultValue={data.pointsRules.capPct} /></label>
      <label>{t('OW and AOW Welcome Points validity (months)', '开放水域及进阶开放水域课程迎新积分有效期（月）')}<input name="welcomeExpiryMonths" type="number" min="1" max="1200" step="1" required defaultValue={data.pointsRules.welcomeExpiryMonths} /></label>
      <label>{t('All other points validity (months)', '其他所有积分有效期（月）')}<input name="expiryMonths" type="number" min="1" max="1200" step="1" required defaultValue={data.pointsRules.expiryMonths} /></label>
      <button className="btn btn-secondary span-2">{t('Save points rules', '保存积分规则')}</button>
    </form>

    <form action={updateSettings} className="booking-form portal-form">
      <h3 className="span-2">{t('Tioman Welcome Points', '刁曼岛迎新积分')}</h3>
      <input type="hidden" name="key" value="tioman_welcome_points" />
      <p className="portal-hint span-2">{t('Set a fixed award for each course. Leave a field blank to give no Welcome Points for that course. Changes apply to future completions.', '可分别设置两门课程的固定迎新积分。留空表示该课程不发放迎新积分。更改仅适用于之后完成的课程。')}</p>
      <label>{t('Open Water Welcome Points', '开放水域课程迎新积分')}
        <input name="open_water" type="number" min="1" max="2147483647" step="1" defaultValue={data.welcomePoints.openWater ?? ''} />
      </label>
      <label>{t('Advanced Open Water Welcome Points', '进阶开放水域课程迎新积分')}
        <input name="advanced_open_water" type="number" min="1" max="2147483647" step="1" defaultValue={data.welcomePoints.advancedOpenWater ?? ''} />
      </label>
      <button className="btn btn-secondary span-2">{t('Save Welcome Points', '保存迎新积分')}</button>
    </form>

    <form action={updateSettings} className="booking-form portal-form">
      <h3 className="span-2">{t('Default trip exchange rate', '行程默认汇率')}</h3>
      <input type="hidden" name="key" value="default_rm_rate" />
      <label>{t('RM per 1 unit of trip currency', '每 1 行程币种兑 RM')}<input name="rmRate" type="number" min="0.0001" step="0.0001" required defaultValue={data.defaultRmRate} /></label>
      <p className="portal-hint span-2">{t('Applies to NEW trips only — existing trips keep the rate fixed at their creation.', '仅适用于新行程——已有行程保留创建时锁定的汇率。')}</p>
      <button className="btn btn-secondary span-2">{t('Save default rate', '保存默认汇率')}</button>
    </form>

    <InstructorAccess access={data.instructorAccess} />

    <form action={updateSettings} className="booking-form portal-form">
      <h3 className="span-2">{t('Public WhatsApp', '公开 WhatsApp 联系方式')}</h3>
      <input type="hidden" name="key" value="public_whatsapp" />
      <label className="span-2">{t('Phone number with country code', '含国家代码的电话号码')}
        <input name="number" type="tel" pattern={'\\+[1-9][0-9]{6,14}'} maxLength={16} defaultValue={data.publicWhatsApp} />
      </label>
      <p className="portal-hint span-2">{t('Start with + and use digits only. Leave blank to hide the WhatsApp link on Contact.', '请以 + 开头，后接数字。留空即可隐藏联系页面上的 WhatsApp 链接。')}</p>
      <button className="btn btn-secondary span-2">{t('Save public number', '保存公开号码')}</button>
    </form>

    <form action={updateSettings} className="booking-form portal-form">
      <h3 className="span-2">{t('Payment instructions', '付款说明')}</h3>
      <input type="hidden" name="key" value="payment_instructions" />
      <p className="portal-hint span-2">{data.paymentInstructions.sample
        ? t('Currently labelled SAMPLE — confirm only when the bank details are final.', '当前标注为示例——仅在银行资料确定后确认。')
        : t('Confirmed by Iris — shown to divers as live instructions.', 'Iris 已确认——作为正式说明向潜水员展示。')}</p>
      <div className="translate-field ta span-2">
        <label htmlFor="instructions-en">{t('Instructions (English)', '付款说明（英文）')}</label>
        <textarea id="instructions-en" name="instructionsEn" ref={instructionsEn} rows={3} defaultValue={data.paymentInstructions.en} placeholder={t('Bank transfer details shown on invoices…', '显示在账单上的银行转账资料…')} />
        <TranslateButton from="zh" to="en" getTexts={() => [instructionsZh.current?.value ?? '']} onResults={([v]) => { if (v && instructionsEn.current) instructionsEn.current.value = v }} />
      </div>
      <div className="translate-field ta span-2">
        <label htmlFor="instructions-zh">{t('Instructions (Chinese)', '付款说明（中文）')}</label>
        <textarea id="instructions-zh" name="instructionsZh" ref={instructionsZh} rows={3} defaultValue={data.paymentInstructions.zh} placeholder={t('Bank transfer details shown on invoices…', '显示在账单上的银行转账资料…')} />
        <TranslateButton from="en" to="zh" getTexts={() => [instructionsEn.current?.value ?? '']} onResults={([v]) => { if (v && instructionsZh.current) instructionsZh.current.value = v }} />
      </div>
      <div className="portal-field span-2">
        <span className="portal-field-label" id="payment-confirm-label">{t('Confirmation', '确认')}</span>
        <div className="kind-pills" role="group" aria-labelledby="payment-confirm-label">
          <label className="kind-pill"><input type="checkbox" name="confirmed" defaultChecked={!data.paymentInstructions.sample} /><span>{t('Iris confirms these bank details are final (removes the Sample label)', 'Iris 确认银行资料为最终版本（移除示例标注）')}</span></label>
        </div>
      </div>
      <button className="btn btn-secondary span-2">{t('Save payment instructions', '保存付款说明')}</button>
    </form>
  </section>
}
