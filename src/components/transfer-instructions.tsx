import type { TransferInstructions } from '@/lib/payment-instructions'

export default function TransferInstructionsView({ instructions, locale }: {
  instructions: TransferInstructions
  locale: 'en' | 'zh'
}) {
  const text = instructions[locale]
  return <div className="my-guidance">
    <strong>{locale === 'zh' ? '付款说明' : 'Payment instructions'}</strong>
    {instructions.sample && <span className="status-badge tone-neutral">{locale === 'zh' ? '示例' : 'Sample'}</span>}
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text || (locale === 'zh'
      ? '转账前请向 Okim Dive 确认收款资料。'
      : 'Contact Okim Dive for the receiving account details before transferring.')}</p>
  </div>
}
