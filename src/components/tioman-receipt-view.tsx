'use client'
import { useLocale } from '@/lib/use-locale'
import type { readTiomanReceipt } from '@/lib/tioman-documents'

export default function TiomanReceiptView({
  receipt,
}: {
  receipt: NonNullable<Awaited<ReturnType<typeof readTiomanReceipt>>>
}) {
  const locale = useLocale()
  const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
  const money = (minor: number) => 'MYR ' + (minor / 100).toFixed(2)
  return (
    <article className="invoice-doc" data-locale-managed>
      <div className="invoice-head">
        <div>
          <p className="invoice-brand">Okim Dive</p>
          <h1>{t('Payment receipt', '收款收据')}</h1>
        </div>
        <button className="btn btn-primary no-print" onClick={() => window.print()}>
          {t('Print / save as PDF', '打印／保存为 PDF')}
        </button>
      </div>
      <dl className="invoice-meta">
        <div>
          <dt>{t('Receipt number', '收据编号')}</dt>
          <dd>{receipt.number}</dd>
        </div>
        <div>
          <dt>{t('Paid by', '付款人')}</dt>
          <dd>{receipt.payerName}</dd>
        </div>
        <div>
          <dt>{t('Payment date', '付款日期')}</dt>
          <dd>{receipt.bankDate}</dd>
        </div>
        <div>
          <dt>{t('Transfer reference', '转账编号')}</dt>
          <dd>{receipt.reference}</dd>
        </div>
      </dl>
      <table className="invoice-table">
        <thead>
          <tr>
            <th>{t('Diver', '潜水员')}</th>
            <th>{t('Amount paid', '支付金额')}</th>
          </tr>
        </thead>
        <tbody>
          {receipt.lines.map((line, i) => (
            <tr key={i}>
              <td>{line.name}</td>
              <td>{money(line.amountMinor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>{t('Total received', '本次实收')}</th>
            <td>{money(receipt.totalMinor)}</td>
          </tr>
        </tfoot>
      </table>
    </article>
  )
}
