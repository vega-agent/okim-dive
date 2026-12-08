/** @type {import('next').NextConfig} */
const nextConfig = {
  // Server runtime (auth, API routes, DB) — no static export.
  // Portability rule (MVP-SPEC §2): host swap must stay a config change.
  serverExternalPackages: ['ws', '@neondatabase/serverless'],
  outputFileTracingIncludes: { '/trips': ['./data/trips/**'] },
  async headers() {
    return [{
      source: '/tioman/roster',
      headers: [
        { key: 'Cache-Control', value: 'private, no-store' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    }]
  },
}

module.exports = (phase) => {
  if (phase === require('next/constants').PHASE_PRODUCTION_BUILD && process.env.VERCEL_ENV === 'production') {
    const required = ['DATABASE_URL', 'AUTH_SECRET', 'AUTH_URL',
      'IRIS_DOCUMENT_EMAIL', 'RESEND_API_KEY', 'EMAIL_FROM']
    const missing = required.filter(key => !process.env[key]?.trim())
    if (missing.length) throw new Error('Missing production settings: ' + missing.join(', '))
    const authUrl = new URL(process.env.AUTH_URL)
    if (authUrl.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(authUrl.hostname)) {
      throw new Error('AUTH_URL must use the public HTTPS address for production.')
    }
  }
  return nextConfig
}
