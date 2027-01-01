const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { eq } = require('drizzle-orm')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')
const { readTiomanPortal } = require('../../src/lib/tioman-portal-data.ts')
const schema = require('../../src/db/schema.ts')
const {
  recordTiomanPayment,
  recordTiomanOutcome,
  recordTiomanRefund,
  retryTiomanDocument,
} = require('../../src/lib/tioman-payment-actions.ts')
const {
  listTiomanDocuments,
  readIssuedTiomanDocument,
  readTiomanReceipt,
} = require('../../src/lib/tioman-documents.ts')

test('a guest payer covers a member and a guest: independent invoices, original-payer partial refunds and safe forwarding retries', async () => {
  await classFixture(
    async ({ tx, activityId, students, version }) => {
      console.log('Fixture actor and activity', actor, activityId)
      const member = randomUUID(),
        unverified = randomUUID()
      const memberEmail = member + '@example.com',
        guestEmail = unverified + '@example.com'
      await tx.insert(schema.users).values([
        { id: member, email: memberEmail, emailVerified: new Date() },
        { id: unverified, email: guestEmail },
      ])
      await tx
        .update(schema.tiomanParticipants)
        .set({ email: memberEmail.toUpperCase() })
        .where(eq(schema.tiomanParticipants.id, students[0]))
      await tx
        .update(schema.tiomanParticipants)
        .set({ email: guestEmail })
        .where(eq(schema.tiomanParticipants.id, students[1]))
      const mail = () =>
        tx.select().from(schema.tiomanDocumentMail).where(eq(schema.tiomanDocumentMail.activityId, activityId))
      const memberDocs = () => listTiomanDocuments(tx, { userId: member })
      const pay = form({
        activityId,
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        payerName: 'Sponsor',
        payerPhone: '555',
        bankDate: '2025-03-01',
        reference: 'SHARED',
        receivingAccount: 'Main', bankId: randomUUID(),
        total: '400',
        documentLocale: 'zh',
        allocations: JSON.stringify(
          students.slice(0, 2).map((participantId) => ({ participantId, amount: '200' })),
        ),
      })
      const originalMailbox = process.env.IRIS_DOCUMENT_EMAIL
      try {
        delete process.env.IRIS_DOCUMENT_EMAIL
        const { mailUnconfirmed, ...payment } = await recordTiomanPayment(pay)
        assert.equal(mailUnconfirmed, true)
        assert.equal(payment.status, 'saved')
        const [queued] = await mail()
        assert.equal(queued.id, payment.receiptId)
        assert.equal(queued.status, 'failed')
        assert.equal(queued.attemptedAt, null)
        assert.equal(queued.firstAttemptAt, null)
        assert.equal(queued.recipient, null)
        assert.match(queued.body, /收款收据/)
        assert.match(queued.body, /Student 0/)
        assert.match(queued.body, /Student 1/)
        assert.match(queued.body, /MYR 400.00/)
        process.env.IRIS_DOCUMENT_EMAIL = 'iris-forwarding@example.com'
        const current = async (documentId = payment.receiptId) => form({ documentId, mailRevision:
          (await readTiomanPortal()).documentMail.find(row => row.id === documentId).revision })
        const retry = await current()
        await retryTiomanDocument(retry)
        const [sent] = await mail()
        assert.equal(sent.recipient, process.env.IRIS_DOCUMENT_EMAIL)
        assert.equal(sent.status, 'suppressed')
        await retryTiomanDocument(retry)
        assert.deepEqual(await recordTiomanPayment(pay), payment)
        assert.deepEqual(await mail(), [sent])
        assert.deepEqual(await memberDocs(), [])
        assert.equal(await readTiomanReceipt(tx, { id: member }, payment.receiptId), null)

        async function complete(i) {
          const intent = form({
            activityId,
            participantId: students[i],
            expectedVersion: await version(),
            mutationKey: randomUUID(),
            outcome: 'complete',
            confirmedParticipantEmail: i === 0 ? memberEmail.toUpperCase() : guestEmail,
            attendanceConfirmed: 'on',
          })
          const result = await recordTiomanOutcome(intent)
          assert.equal(result.status, 'saved')
          assert.deepEqual(await recordTiomanOutcome(intent), result)
          return 'tioman-invoice-' + result.outcomeId
        }
        const firstInvoice = await complete(0)
        const [entry] = await memberDocs()
        assert.equal(entry.id, firstInvoice)
        const invoice = await readIssuedTiomanDocument(tx, { id: member }, 'invoice', firstInvoice)
        assert.deepEqual(invoice.facts.lines, [{ en: 'Fun dive', zh: '休闲潜水', amountMinor: 20000 }])
        assert.equal(invoice.facts.name, 'Student 0')
        assert.equal((await mail()).length, 1)
        const secondInvoice = await complete(1)
        const guestMail = (await mail()).find((row) => row.id === secondInvoice)
        assert.equal(guestMail.status, 'suppressed')
        assert.equal(guestMail.recipient, process.env.IRIS_DOCUMENT_EMAIL)
        assert.match(guestMail.body, /Student 1/)
        assert.doesNotMatch(guestMail.body, /Student 0|Sponsor|SHARED/)
        for (const id of [member, unverified, undefined])
          assert.equal(await readIssuedTiomanDocument(tx, { id }, 'invoice', secondInvoice), null)
        assert.equal(
          (await readIssuedTiomanDocument(tx, { id: actor, role: 'instructor' }, 'invoice', secondInvoice)).facts
            .totalMinor,
          20000,
        )

        const [source] = await tx
          .select()
          .from(schema.tiomanAllocations)
          .where(eq(schema.tiomanAllocations.participantId, students[0]))
        const refund = form({
          activityId,
          participantId: students[0],
          allocationId: source.id,
          expectedVersion: await version(),
          mutationKey: randomUUID(),
          bankDate: '2025-04-05',
          amount: '25.50',
          reason: 'Correction',
          completedCorrection: 'on',
        })
        const returned = await recordTiomanRefund(refund)
        assert.equal(returned.status, 'saved')
        assert.deepEqual(await recordTiomanRefund(refund), returned)
        const refundId = 'tioman-refund-' + returned.refundId
        const refundMail = (await mail()).find((row) => row.id === refundId)
        assert.equal(refundMail.recipient, process.env.IRIS_DOCUMENT_EMAIL)
        assert.match(refundMail.body, /Sponsor/)
        assert.match(refundMail.body, /Student 0/)
        assert.match(refundMail.body, /MYR 25.50/)
        assert.doesNotMatch(refundMail.body, /Student 1|MYR 400.00/)
        assert.equal(await readIssuedTiomanDocument(tx, { id: member }, 'refund', refundId), null)
        assert.deepEqual(await readIssuedTiomanDocument(tx, { id: member }, 'invoice', firstInvoice), invoice)
        assert.deepEqual(await memberDocs(), [entry])
        assert.equal((await listTiomanDocuments(tx, { portal: true })).length, 4)
        assert.equal((await mail()).length, 3)

        // A paused receipt sender may still submit its payload after a long delay.
        // A finished attempt with an uncertain response still needs review.
        const mailId = eq(schema.tiomanDocumentMail.id, payment.receiptId)
        const state = async () => (await tx.select().from(schema.tiomanDocumentMail).where(mailId))[0]
        const lease = { status: 'sending', firstAttemptAt: new Date(), attemptedAt: new Date() }
        await tx.update(schema.tiomanDocumentMail).set(lease).where(mailId)
        await retryTiomanDocument(await current())
        assert.equal((await state()).status, 'sending')
        await tx
          .update(schema.tiomanDocumentMail)
          .set({ attemptedAt: new Date(Date.now() - 120000) })
          .where(mailId)
        await retryTiomanDocument(await current())
        assert.equal((await state()).status, 'sending')
        await tx.update(schema.tiomanDocumentMail).set({ status: 'uncertain' }).where(mailId)
        await retryTiomanDocument(await current())
        assert.equal((await state()).status, 'review')
        assert.equal((await state()).firstAttemptAt.getTime(), lease.firstAttemptAt.getTime())
        assert.equal((await state()).body, sent.body)
        await tx
          .update(schema.tiomanDocumentMail)
          .set({ status: 'uncertain', firstAttemptAt: new Date(Date.now() - 86400001) })
          .where(mailId)
        await retryTiomanDocument(await current())
        assert.equal((await state()).status, 'review')

        // A stalled invoice also cannot be taken over.
        const invoiceMail = eq(schema.tiomanDocumentMail.id, secondInvoice)
        await tx.update(schema.tiomanDocumentMail)
          .set({ ...lease, attemptedAt: new Date(Date.now() - 120000) }).where(invoiceMail)
        await retryTiomanDocument(await current(secondInvoice))
        assert.equal((await mail()).find((row) => row.id === secondInvoice).status, 'sending')

        // An old event has no queued message. Replaying its financial mutation cannot backfill one.
        await tx.delete(schema.tiomanDocumentMail).where(eq(schema.tiomanDocumentMail.id, payment.receiptId))
        assert.deepEqual(await recordTiomanPayment(pay), payment)
        assert.equal((await mail()).length, 2)
      } finally {
        if (originalMailbox === undefined) delete process.env.IRIS_DOCUMENT_EMAIL
        else process.env.IRIS_DOCUMENT_EMAIL = originalMailbox
      }
    },
    { kind: 'fun_dive' },
  )
})
