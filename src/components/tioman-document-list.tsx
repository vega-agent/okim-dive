'use client'

import { documentLabels, documentMoney } from '@/lib/tioman-document-format'
import type { listTiomanDocuments } from '@/lib/tioman-documents'
import { retryTiomanDocument } from '@/lib/tioman-payment-actions'
import { useLocale } from '@/lib/use-locale'
import type { tiomanDocumentMail } from '@/db/schema'

type Mail = Pick<typeof tiomanDocumentMail.$inferSelect, 'id' | 'status' | 'recipient'>

const deliveryLabels = {
  failed: ['Email could not be sent', '邮件未能发送'],
  pending: ['Pending', '待发送'],
  sending: ['Sending', '发送中'],
  suppressed: ['Email suppressed', '邮件发送已关闭'],
  accepted: ['Accepted by email provider', '邮件服务已接收'],
  uncertain: ['Delivery unconfirmed', '发送结果待确认'],
  review: ['Check delivery in the email provider', '请到邮件服务中核实发送结果'],
}

export default function TiomanDocumentList({
  documents,
  messages = [],
}: {
  documents: Awaited<ReturnType<typeof listTiomanDocuments>>
  messages?: Mail[]
}) {
  const locale = useLocale()
  const byId = new Map(messages.map((m) => [m.id, m]))
  return (
    <ul className="portal-list portal-receipts">
      {documents.map((doc) => {
        const mail = byId.get(doc.id)
        const path = doc.kind === 'invoice' ? '/invoice/' : '/receipt/'
        return (
          <li key={doc.id}>
            <a href={path + encodeURIComponent(doc.id)}>
              {documentLabels(doc.kind, locale).title} {doc.number} · {doc.name} · {doc.date} ·{' '}
              {documentMoney(doc.totalMinor)}
            </a>
            {mail && (
              <form className="portal-guest-mail" action={retryTiomanDocument}>
                <input type="hidden" name="documentId" value={doc.id} />
                <span>
                  {mail.recipient ?? (locale === 'zh' ? '尚未设置 Iris 的邮箱' : 'Iris’s email is missing')} ·{' '}
                  {deliveryLabels[mail.status][locale === 'zh' ? 1 : 0]}
                </span>
                {['pending', 'sending', 'uncertain', 'failed'].includes(mail.status) && (
                  <button className="btn btn-secondary btn-compact">
                    {locale === 'zh' ? '重试发送' : 'Retry email'}
                  </button>
                )}
              </form>
            )}
          </li>
        )
      })}
    </ul>
  )
}
