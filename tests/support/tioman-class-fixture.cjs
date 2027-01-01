const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('./tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { eq } = require('drizzle-orm')

const actor = randomUUID()
let activeTransaction
for (const [name, exports] of [
  [
    '@/db',
    {
      get db() { return activeTransaction },
      transactionDb: {
        transaction: (callback) => activeTransaction.transaction(callback),
      },
    },
  ],
  ['@/auth', { auth: async () => ({ user: { id: actor, role: 'instructor' } }) }],
  ['next/cache', { revalidatePath() {} }],
]) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
function form(values) {
  const result = new FormData()
  for (const [key, value] of Object.entries(values)) result.set(key, String(value))
  return result
}

async function classFixture(exercise, options = {}) {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const activityId = randomUUID()
  const students = ['A', 'B', 'C'].map(() => randomUUID())
  const previousOwner = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  const rollback = Error('Rollback the synthetic class')
  try {
    const db = drizzle(client, { schema })
    await assert.rejects(
      db.transaction(async (tx) => {
        activeTransaction = tx
        await tx.insert(schema.users).values({ id: actor, email: actor + '@example.com', emailVerified: new Date() })
        const [iris] = await tx.select().from(schema.tiomanInstructors).where(eq(schema.tiomanInstructors.isIris, true))
        await tx.insert(schema.tiomanActivities).values({
          id: activityId,
          kind: options.kind ?? 'open_water',
          instructorId: iris.id,
          startDay: '2025-04-01',
          endDay: '2025-04-03',
          shop: 'Local rehearsal',
          capacity: 4,
          privateGroup: true,
          shopConfirmedAt: new Date(),
          shopConfirmedBy: actor,
          instructorConfirmedAt: new Date(),
          instructorConfirmedBy: actor,
          courseTiersMinor: options.kind === 'fun_dive' ? null : { 1: 180000, 2: 170000, 3: 140000, 4: 140000 },
        })
        for (const [index, id] of students.entries()) {
          await tx.insert(schema.tiomanParties).values({
            id,
            activityId,
            organiserName: 'Organiser',
            organiserPhone: '555',
            intakeChannel: 'walk_in',
            holdStatus: 'held',
            shopHoldGranted: true,
            holdDeadline: '2098-05-01',
          })
          const fee = options.kind === 'fun_dive' ? 20000 : index === 2 ? 140000 : 170000
          await tx.insert(schema.tiomanParticipants).values({
            id,
            partyId: id,
            activityId,
            name: 'Student ' + index,
            priceMinor: fee,
            depositMinor: options.kind === 'fun_dive' ? 6000 : fee / 2,
          })
        }
        const { recordTiomanPayment } = require('../../src/lib/tioman-payment-actions.ts')
        const version = async () =>
          (await tx.select().from(schema.tiomanActivities).where(eq(schema.tiomanActivities.id, activityId)))[0].version
        async function pay(rows, extra = {}) {
          const payment = form({
            activityId,
            expectedVersion: await version(),
            mutationKey: randomUUID(),
            payerName: 'Mei',
            payerPhone: '555',
            bankDate: '2025-03-01',
            reference: randomUUID(),
            receivingAccount: 'Main', bankId: randomUUID(),
            total: (rows.reduce((sum, [, minor]) => sum + minor, 0) / 100).toFixed(2),
            allocations: JSON.stringify(
              rows.map(([i, minor]) => ({
                participantId: students[i],
                amount: (minor / 100).toFixed(2),
              })),
            ),
            ...extra,
          })
          let result = await recordTiomanPayment(payment)
          if (result.status === 'possible_duplicate') {
            payment.set('distinctFrom', result.distinctFrom)
            result = await recordTiomanPayment(payment)
          }
          assert.equal(result.status, 'saved', JSON.stringify(result))
          return result
        }
        const account = (i) => require('../../src/lib/tioman-finance.ts').readTiomanAccount(tx, students[i])
        await exercise({
          tx,
          activityId,
          students,
          pay,
          account,
          version,
          client,
        })
        throw rollback
      }),
      (e) => e === rollback,
    )
  } finally {
    if (previousOwner === undefined) delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
    else process.env.OKIM_REGISTRATION_OWNER_USER_ID = previousOwner
    activeTransaction = undefined
    client.release()
    await pool.end()
  }
}

module.exports = { classFixture, form, actor }
