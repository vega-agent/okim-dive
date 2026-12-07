import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { transactionDb } from '@/db'
import { readInvoice } from '@/lib/payment-documents'
import SiteFooter from '@/components/site-footer'
import TiomanDocumentView from '@/components/tioman-receipt-view'
import { readIssuedTiomanDocument } from '@/lib/tioman-documents'
import InvoiceView from '@/components/invoice-view'
import '../../../../styles/portal-tabs.css'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Invoice - Okim Dive' }

export default async function InvoicePage({ params: paramsPromise }: { params: Promise<{ bookingId: string }> }) {
  const params = await paramsPromise
  const session = await auth()
  if (!session?.user?.id) redirect('/book')
  if (!transactionDb) notFound()
  if (params.bookingId.startsWith('tioman-invoice-')) {
    const document = await readIssuedTiomanDocument(transactionDb, session.user, 'invoice', params.bookingId)
    if (!document) notFound()
    return <main className="ocean-journey invoice-page"><section className="trips-section"><div className="container">
      <TiomanDocumentView {...document} />
    </div></section></main>
  }
  const invoice = await readInvoice(transactionDb, session.user, params.bookingId)
  if (!invoice) notFound()
  return <><main className="ocean-journey invoice-page"><section className="trips-section"><div className="container">
    <InvoiceView invoice={invoice} />
  </div></section></main><SiteFooter /></>
}
