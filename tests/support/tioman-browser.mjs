import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { cp, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import local from './tioman-local.cjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
function runConfig() {
  const id = process.env.TIOMAN_RUN_ID
  const baseURL = process.env.TIOMAN_BASE_URL
  assert.match(id ?? '', /^[a-f0-9-]{36}$/)
  const { port } = new URL(baseURL)
  assert.equal(baseURL, 'http://127.0.0.1:' + port)
  assert.ok(Number(port) > 1023 && !['3100','3220','55433'].includes(port))
  return { id, baseURL, port, instructorEmail: 'tioman-instructor-' + id + '@example.com' }
}

// The only replacement for production source is the isolated copy's connection
// module. Use the actual HTTP Drizzle driver for reads, including its array-mode
// and raw date/timestamp semantics. All transactions and row locks run over TCP.
const testAdapter = `
import { headers } from 'next/headers'
import { drizzle as http } from 'drizzle-orm/neon-http'
import { drizzle as tcp } from 'drizzle-orm/neon-serverless'
import { Pool, types } from '@neondatabase/serverless'
import * as schema from './schema'
const { createTiomanPool } = require('../../tests/support/tioman-local.cjs')
const pool = createTiomanPool(Pool)
const rawTypes = {
  getTypeParser(oid: number) {
    if ([1082,1114,1184].includes(oid)) return (value: string) => value
    return types.getTypeParser(oid, 'text')
  }
}
const read = async (text: string, values: unknown[], options: {arrayMode?:boolean}) => {
  if (text.includes('from "trips"') && (await headers()).get('x-test-catalogue-failure') === '1')
    throw Error('Simulated catalogue read failure')
  return pool.query({ text, values, types:rawTypes, rowMode:options.arrayMode ? 'array' : undefined })
}
export const db = http(read as never, {schema})
export const transactionDb = tcp(pool,{schema})
export {schema}
`
const identityRoute = `
import { sql } from 'drizzle-orm'
import { transactionDb } from '@/db'
export const dynamic = 'force-dynamic'
let attestation:Promise<void> | undefined
async function attestTransaction() {
  const rollback=Error('Expected test rollback')
  const id='tioman-probe-'+process.env.TIOMAN_RUN_ID
  try {
    await transactionDb.transaction(async tx=>{
      const probe=()=>tx.execute(sql\`select pg_backend_pid() as pid, txid_current()::text as xid\`)
      const first=(await probe()).rows[0]
      const concurrent=await Promise.all([probe(),probe(),probe()])
      if(concurrent.some(q=>q.rows[0].pid!==first.pid || q.rows[0].xid!==first.xid))
        throw Error('Tioman browser adapter did not pin a transaction to one PostgreSQL connection')
      await tx.execute(sql\`insert into tioman_instructors(id,name) values(\${id},'Rollback probe')\`)
      throw rollback
    })
  } catch(error) {
    if(error!==rollback) throw error
  }
  const residue=await transactionDb.execute(sql\`select id from tioman_instructors where id=\${id}\`)
  if(residue.rows.length){
    await transactionDb.execute(sql\`delete from tioman_instructors where id=\${id}\`)
    throw Error('Tioman browser adapter failed its rollback check')
  }
}
export async function GET() {
  attestation ??= attestTransaction()
  await attestation
  const result = await transactionDb.execute(sql\`SELECT current_database() AS database, current_user AS role,
    host(inet_server_addr()) AS host, inet_server_port() AS port\`)
  return Response.json({...result.rows[0],run:process.env.TIOMAN_RUN_ID,emailDisabled:process.env.OKIM_DISABLE_EMAILS==='1'})
}
`

async function startApp() {
  const config = runConfig()
  // Fail before building the isolated app or writing the transaction probe.
  const preflight = await local.openTiomanLocal()
  await preflight.end()
  const dir = await mkdtemp(join(tmpdir(),'okim-tioman-app-'))
  let child
  let stopping = false
  function terminate() {
    stopping = true
    child?.kill('SIGTERM')
  }
  process.on('SIGTERM',terminate)
  process.on('SIGINT',terminate)
  try {
    for (const name of ['app','src','styles','assets','public','data','package.json','tsconfig.json',
      'next.config.js','postcss.config.js','tailwind.config.js','eslint.config.mjs']) {
      await cp(join(root,name),join(dir,name),{recursive:true})
    }
    await symlink(join(root,'node_modules'),join(dir,'node_modules'),'dir')
    await mkdir(join(dir,'tests/support'),{recursive:true})
    await cp(join(root,'tests/support/tioman-local.cjs'),join(dir,'tests/support/tioman-local.cjs'))
    await writeFile(join(dir,'src/db/index.ts'),testAdapter)
    await mkdir(join(dir,'app/api/tioman-test-identity'),{recursive:true})
    await writeFile(join(dir,'app/api/tioman-test-identity/route.ts'),identityRoute)
    const env = {
      PATH:process.env.PATH, HOME:dir, TMPDIR:tmpdir(), WATCHPACK_POLLING:'true', NEXT_TELEMETRY_DISABLED:'1', TZ:'UTC',
      AUTH_URL:config.baseURL, NEXTAUTH_URL:config.baseURL, NEXT_PUBLIC_SITE_URL:config.baseURL,
      OKIM_PUBLIC_ORIGIN:config.baseURL,
      AUTH_SECRET:process.env.TIOMAN_TEST_AUTH_SECRET, AUTH_TRUST_HOST:'true', OKIM_DISABLE_EMAILS:'1',
      TIOMAN_REHEARSAL:local.profile,
      OKIM_REGISTRATION_OWNER_USER_ID:'registration-owner-'+config.id, AUTH_INSTRUCTOR_EMAILS:config.instructorEmail, IRIS_DOCUMENT_EMAIL:config.instructorEmail, TIOMAN_RUN_ID:config.id,
    }
    const next = join(dir,'node_modules/next/dist/bin/next')
    async function run(args) {
      const code = await new Promise((done,reject) => {
        child = spawn(process.execPath,[next,...args],{cwd:dir,env,stdio:'inherit'})
        child.once('error',reject)
        child.once('exit',(code,signal)=> done(stopping && (signal === 'SIGTERM' || code === 143) ? 0 : code ?? 1))
      })
      if (code) throw Error('Isolated Next.js exited with code '+code)
    }
    const production = process.env.TIOMAN_BROWSER_BUILD === '1'
    if (production) await run(['build','--webpack'])
    if (stopping) return
    await run([...(production ? ['start'] : ['dev','--webpack']),'-H','127.0.0.1','-p',config.port])
  } finally {
    process.off('SIGTERM',terminate)
    process.off('SIGINT',terminate)
    await rm(dir,{recursive:true,force:true})
  }
}

export async function openTiomanBrowserDb() {
  const {baseURL,id} = runConfig()
  const response = await fetch(baseURL+'/api/tioman-test-identity',{redirect:'error'})
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{...local.target,run:id,emailDisabled:true})
  return local.openTiomanLocal()
}

export async function openTiomanSession(page, role = 'instructor', registrationOwner = false) {
  const {baseURL,instructorEmail} = runConfig()
  assert.ok(['instructor','customer','diver'].includes(role))
  const userId = registrationOwner ? 'registration-owner-'+runConfig().id : 'tioman-browser-' + randomUUID()
  const customerId = userId
  const email = role==='instructor' ? instructorEmail : userId+'@example.com'
  const token = randomUUID()
  const pool = await openTiomanBrowserDb()
  const conn = await pool.connect()
  const cleanup = async () => {
    try {
      await conn.query('BEGIN')
      await conn.query('DELETE FROM sessions WHERE "sessionToken"=$1 AND "userId"=$2',[token,userId])
      await conn.query('DELETE FROM customers WHERE id=$1 AND user_id=$1',[userId])
      await conn.query('DELETE FROM users WHERE id=$1',[userId])
      await conn.query('COMMIT')
    } catch(error) {
      await conn.query('ROLLBACK')
      throw error
    } finally {conn.release(); await pool.end()}
  }
  try {
    await conn.query('BEGIN')
    // Auth.js stores UTC in these timestamp-without-time-zone adapter columns.
    await conn.query(`INSERT INTO users(id,name,email,"emailVerified",role) VALUES($1,$1,$2,(now() AT TIME ZONE 'UTC'),$3)`,
      [userId,email,role==='instructor' ? 'instructor' : 'customer'])
    await conn.query('INSERT INTO customers(id,user_id,name,email) VALUES($1,$1,$1,$2)',[userId,email])
    await conn.query(`INSERT INTO sessions("sessionToken","userId",expires) VALUES($1,$2,(now() AT TIME ZONE 'UTC')+interval '1 hour')`,[token,userId])
    await conn.query('COMMIT')
    await page.context().addCookies([{name:'authjs.session-token',value:token,url:baseURL,httpOnly:true,sameSite:'Lax'}])
  } catch(error) {
    await conn.query('ROLLBACK')
    await cleanup()
    throw error
  }
  return { userId,customerId,email,cleanup }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'serve') {
  await startApp()
}
