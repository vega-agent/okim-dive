import { createHmac, timingSafeEqual } from 'node:crypto'

function signature(linkId: string) {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw Error('Missing authentication configuration')
  return createHmac('sha256', secret)
    .update('okim-tioman-roster:v1:' + linkId)
    .digest('base64url')
}

export function rosterPath(linkId: string) {
  return '/tioman/roster#' + linkId + '.' + signature(linkId)
}

export function rosterLinkId(token: unknown) {
  if (typeof token !== 'string' || token.length !== 80) return null
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-zA-Z0-9_-]{43})$/.exec(
    token,
  )
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(match[1])))) return null
  return match[1]
}
