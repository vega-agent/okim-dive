import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { transactionDb } from '@/db'
import { readReceipt } from '@/lib/payment-documents'
import { readTiomanReceipt } from '@/lib/tioman-documents'
import TiomanReceiptView from '@/components/tioman-receipt-view'
import ReceiptView from '@/components/receipt-view'

export const dynamic = 'force-dynamic'
export default async function ReceiptPage({ params: paramsPromise }: { params: Promise<{ paymentId: string }> }) {
  const params = await paramsPromise
  const session = await auth()
  if (!session?.user?.id) redirect('/book')
  if (!transactionDb) notFound()
  if (/^tioman-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(params.paymentId)) {
    const receipt = await readTiomanReceipt(transactionDb, session.user, params.paymentId)
    if (receipt)
      return (
        <main className="ocean-journey invoice-page">
          <section className="trips-section">
            <div className="container">
              <TiomanReceiptView receipt={receipt} />
            </div>
          </section>
        </main>
      )
  }
  const receipt = await readReceipt(transactionDb, session.user, params.paymentId)
  if (!receipt) notFound()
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
