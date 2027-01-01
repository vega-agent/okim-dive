import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { transactionDb } from '@/db'
import { readReceipt } from '@/lib/payment-documents'
import { paymentFacts } from '@/lib/tioman-document-format'
import { readTiomanReceipt, readIssuedTiomanDocument } from '@/lib/tioman-documents'
import TiomanDocumentView from '@/components/tioman-receipt-view'
import ReceiptView, { WithdrawnReceipt } from '@/components/receipt-view'

export const dynamic = 'force-dynamic'
export default async function ReceiptPage({ params: paramsPromise }: { params: Promise<{ paymentId: string }> }) {
  const params = await paramsPromise
  const session = await auth()
  if (!session?.user?.id) redirect('/book')
  if (!transactionDb) notFound()
  const refund = params.paymentId.startsWith('tioman-refund-')
  if (refund || /^tioman-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(params.paymentId)) {
    const receipt = refund ? null : await readTiomanReceipt(transactionDb, session.user, params.paymentId)
    if (receipt && 'withdrawn' in receipt) return <WithdrawnReceipt />
    const document = refund ? await readIssuedTiomanDocument(transactionDb, session.user, 'refund', params.paymentId)
      : receipt && {facts: paymentFacts(receipt), kind: 'payment' as const, number: receipt.number}
    if (!document) notFound()
    return <main className="ocean-journey invoice-page"><section className="trips-section"><div className="container">
      <TiomanDocumentView {...document} />
    </div></section></main>
  }
  const receipt = await readReceipt(transactionDb, session.user, params.paymentId)
  if (!receipt) notFound()
  if ('withdrawn' in receipt) return <WithdrawnReceipt />
  return (
    <main className="ocean-journey invoice-page">
      <section className="trips-section">
        <div className="container">
          <ReceiptView receipt={receipt} />
        </div>
      </section>
    </main>
  )
}
