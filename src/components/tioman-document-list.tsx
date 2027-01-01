'use client'

import type { ReactNode } from 'react'
import { documentLabels, documentMoney } from '@/lib/tioman-document-format'
import type { listTiomanDocuments } from '@/lib/tioman-documents'
import { retryTiomanDocument } from '@/lib/tioman-payment-actions'
import { useLocale } from '@/lib/use-locale'
import type { TiomanPortalData } from '@/lib/tioman-portal-data'
import { mailGuidance, canSendMail } from './mail-guidance'

export default function TiomanDocumentList({
  documents,
  messages = [],
  paymentAction,
}: {
  documents: Awaited<ReturnType<typeof listTiomanDocuments>>
  messages?: TiomanPortalData['documentMail']
  paymentAction?: (receiptId: string) => ReactNode
}) {
  const locale = useLocale()
  const t = (en: string, zh: string) => locale === 'zh' ? zh : en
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
            {doc.kind === 'payment' && paymentAction?.(doc.id)}
            {mail && (
              <form className="portal-guest-mail" action={retryTiomanDocument}>
                <input type="hidden" name="documentId" value={doc.id} />
                <input type="hidden" name="mailRevision" value={mail.revision} />
                <span>
                  {mail.recipient ?? (locale === 'zh' ? '尚未设置 Iris 的邮箱' : 'Iris’s email is missing')} ·{' '}
                  {mailGuidance(mail.status, t)}
                </span>
                {canSendMail(mail.status) && (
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
