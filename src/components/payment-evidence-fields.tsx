'use client'

import { useState } from 'react'
import type { EvidenceConflict, EvidenceHint } from '@/lib/payment-evidence'
import type { Locale } from '@/lib/use-locale'

export function PaymentEvidenceFields({ locale, pending }: { locale: Locale; pending: boolean }) {
  const t = (en: string, zh: string) => (locale === 'zh' ? zh : en)
  const [statement, setStatement] = useState(false)
  return (
    <>
      <label>
        {t('Receiving account label', '收款账户简称')}
        <input name="receivingAccount" required maxLength={80} autoComplete="off" disabled={pending} />
      </label>
      <label>
        {t('Private bank record', '内部对账凭据')}
        <select
          value={statement ? 'statement' : 'id'}
          disabled={pending}
          onChange={(e) => setStatement(e.target.value === 'statement')}
        >
          <option value="id">{t('Bank transaction ID', '银行交易流水号')}</option>
          <option value="statement">{t('Statement entry', '银行对账单记录')}</option>
        </select>
      </label>
      {statement ? (
        <>
          <label>
            {t('Statement month', '对账单月份')}
            <input name="statementPeriod" type="month" required placeholder="YYYY-MM" disabled={pending} />
          </label>
          <label>
            {t('Line number', '行号')}
            <input
              name="statementLine"
              inputMode="numeric"
              pattern="[0-9]+"
              maxLength={10}
              required
              disabled={pending}
            />
          </label>
        </>
      ) : (
        <label className="span-2">
          {t('Bank transaction ID', '银行交易流水号')}
          <input name="bankId" required maxLength={128} autoComplete="off" disabled={pending} />
        </label>
      )}
    </>
  )
}

export function evidenceLabel(ref: EvidenceHint, t: (en: string, zh: string) => string) {
  if ('ending' in ref)
    return ref.ending ? t('Bank ID ending ', '银行流水号末尾 ') + ref.ending : t('Bank ID linked', '已关联银行流水号')
  return t('Statement ', '对账单 ') + ref.month + t(', line ' + ref.line, ' · 第 ' + ref.line + ' 行')
}

export function CreditWarning({
  locale,
  conflict,
  pending,
  checked,
  onCheck,
}: {
  locale: Locale
  conflict: EvidenceConflict
  pending: boolean
  checked: boolean
  onCheck: (checked: boolean) => void
}) {
  const t = (en: string, zh: string) => (locale === 'zh' ? zh : en)
  if (conflict.status === 'owner_required')
    return (
      <p role="alert" className="portal-warning span-2">
        {t(
          'A payment with this amount and date is already recorded. Ask Iris to check the bank entries.',
          '已有相同日期和金额的收款，请由 Iris 核对银行记录。',
        )}
      </p>
    )
  if (conflict.status === 'already_recorded')
    return (
      <p role="alert" className="portal-warning span-2">
        {t(
          'This bank entry is already recorded. Check the receipts in Money.',
          '这笔收款已登记，请到财务查看收据。',
        )}
      </p>
    )
  return (
    <div className="span-2 payment-correction">
      <p role="alert" className="portal-warning">
        {conflict.status === 'legacy_match'
          ? t(
              'In Money, link each unlinked receipt to its bank entry first.',
              '请先到财务将尚未关联的收据逐一关联至银行记录。',
            )
          : t('Check each receipt with the same amount and date.', '请逐一核对相同金额和日期的收据。')}
      </p>
      {conflict.matches.map(({ flow, receiptId, hint }, index) => (
        <a key={receiptId} className="text-link" href={'/receipt/' + encodeURIComponent(receiptId)} target="_blank" rel="noreferrer">
          <span>
            {index + 1}. {flow === 'tioman' ? t('Tioman', '刁曼岛') : t('Overseas', '海外行程')}
            {' · '}{hint ? evidenceLabel(hint, t) : t('Not linked', '尚未关联')}
          </span>
        </a>
      ))}
      {conflict.status === 'possible_duplicate' && (
        <label className="portal-complete">
          <input
            type="checkbox"
            name="distinctFrom"
            value={conflict.distinctFrom}
            required
            disabled={pending}
            checked={checked}
            onChange={(e) => onCheck(e.target.checked)}
          />
          {t(
            'I checked every bank entry and confirmed this is a separate transfer.',
            '我已逐笔核对银行记录，确认这是另一笔转账。',
          )}
        </label>
      )}
    </div>
  )
}
