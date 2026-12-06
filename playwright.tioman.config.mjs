import { defineConfig, devices } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'

async function freePort() {
  const socket = createServer()
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve))
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  return port
}

// Playwright loads this config again in a worker. The parent selects the run
// once, so every fixture and route uses the same origin and instructor email.
if (!process.env.TIOMAN_RUN_ID) {
  process.env.TIOMAN_RUN_ID = randomUUID()
  process.env.TIOMAN_BASE_URL = 'http://127.0.0.1:' + await freePort()
}
// Share only this run's synthetic signing key with the callback fixture and copied server.
process.env.TIOMAN_TEST_AUTH_SECRET ??= randomUUID() + randomUUID()
if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(process.env.TIOMAN_RUN_ID))
  throw new Error('Expected a UUID for the Tioman browser run')
const baseURL = process.env.TIOMAN_BASE_URL
const port = Number(new URL(baseURL).port)
if (baseURL !== 'http://127.0.0.1:' + port || port < 1024 || [3100,3220,55433].includes(port))
  throw new Error('Expected an isolated loopback browser port')

export default defineConfig({
  testDir: './tests/tioman', workers: 1, retries: 0, timeout: 90_000,
  outputDir: join(tmpdir(), 'okim-tioman-results-' + process.env.TIOMAN_RUN_ID),
  use: {
    ...devices['Desktop Chrome'], baseURL, reducedMotion:'reduce', trace:'retain-on-failure',
    launchOptions: { args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] },
  },
  webServer: {
    command: 'node tests/support/tioman-browser.mjs serve', url: baseURL + '/api/tioman-test-identity',
    reuseExistingServer: false, timeout: 180_000, gracefulShutdown:{ signal:'SIGTERM',timeout:8000 },
  },
})
