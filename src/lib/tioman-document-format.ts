export type TiomanDocumentKind = 'payment' | 'refund' | 'invoice'
export type TiomanDocumentFacts = {
  name: string
  date: string
  reference?: string
  lines: { en: string; zh: string; amountMinor: number }[]
  totalMinor: number
}

const titles = {
  payment: ['Payment receipt', '收款收据'],
  refund: ['Refund receipt', '退款收据'],
  invoice: ['Completion invoice', '活动发票'],
}

export function documentLabels(kind: TiomanDocumentKind, locale: string) {
  const t = (en: string, zh: string) => (locale === 'zh' ? zh : en)
  return {
    title: titles[kind][locale === 'zh' ? 1 : 0],
    number: kind === 'invoice' ? t('Invoice number', '发票编号') : t('Receipt number', '收据编号'),
    name:
      kind === 'invoice'
        ? t('Diver', '潜水员')
        : kind === 'refund'
          ? t('Refunded to', '退款收款人')
          : t('Paid by', '付款人'),
    date:
      kind === 'invoice'
        ? t('Issued on', '开具日期')
        : kind === 'refund'
          ? t('Refund date', '退款日期')
          : t('Payment date', '付款日期'),
    reference: kind === 'refund' ? t('Original receipt', '原收款收据') : t('Transfer reference', '转账编号'),
    item: kind === 'invoice' ? t('Charge', '费用项目') : t('Diver', '潜水员'),
    amount:
      kind === 'payment'
        ? t('Amount paid', '支付金额')
        : kind === 'refund'
          ? t('Amount refunded', '退款金额')
          : t('Amount', '金额'),
    total:
      kind === 'invoice'
        ? t('Total charges', '费用合计')
        : kind === 'refund'
          ? t('Total refunded', '本次退款')
          : t('Total received', '本次实收'),
  }
}

export const documentMoney = (minor: number) => 'MYR ' + (minor / 100).toFixed(2)

export function paymentFacts(receipt: {
  payerName: string
  bankDate: string
  reference: string
  totalMinor: number
  lines: { name: string; amountMinor: number }[]
}): TiomanDocumentFacts {
  return {
    name: receipt.payerName,
    date: receipt.bankDate,
    reference: receipt.reference,
    totalMinor: receipt.totalMinor,
    lines: receipt.lines.map((line) => ({ en: line.name, zh: line.name, amountMinor: line.amountMinor })),
  }
}
