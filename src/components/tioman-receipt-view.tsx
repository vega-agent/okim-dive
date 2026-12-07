'use client'
import { useLocale } from '@/lib/use-locale'
import {
  documentLabels,
  documentMoney,
  type TiomanDocumentFacts,
  type TiomanDocumentKind,
} from '@/lib/tioman-document-format'

export default function TiomanDocumentView({
  facts,
  number,
  kind,
}: {
  facts: TiomanDocumentFacts
  number: string
  kind: TiomanDocumentKind
}) {
  const locale = useLocale()
  const labels = documentLabels(kind, locale)
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  return (
    <article className="invoice-doc" data-locale-managed>
      <div className="invoice-head">
        <div>
          <p className="invoice-brand">Okim Dive</p>
          <h1>{labels.title}</h1>
        </div>
        <button className="btn btn-primary no-print" onClick={() => window.print()}>
          {t('Print / save as PDF', '打印／保存为 PDF')}
        </button>
      </div>
      <dl className="invoice-meta">
        <div>
          <dt>{labels.number}</dt>
          <dd>{number}</dd>
        </div>
        <div>
          <dt>{labels.name}</dt>
          <dd>{facts.name}</dd>
        </div>
        <div>
          <dt>{labels.date}</dt>
          <dd>{facts.date}</dd>
        </div>
        {facts.reference && (
          <div>
            <dt>{labels.reference}</dt>
            <dd>{facts.reference}</dd>
          </div>
        )}
      </dl>
      <table className="invoice-table">
        <thead>
          <tr>
            <th>{labels.item}</th>
            <th>{labels.amount}</th>
          </tr>
        </thead>
        <tbody>
          {facts.lines.map((line, i) => (
            <tr key={i}>
              <td>{line[locale]}</td>
              <td>{documentMoney(line.amountMinor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>{labels.total}</th>
            <td>{documentMoney(facts.totalMinor)}</td>
          </tr>
        </tfoot>
      </table>
    </article>
  )
}
