import type { Metadata } from 'next'

// Only these existing public illustrations are available to the share image route.
export const shareArt = {
  home: 'Watercolour of a coral reef beneath the surface beside a tropical island.',
  about: 'Watercolour of divers and a sea turtle beside a coral reef.',
  courses: 'Watercolour of a mask, fins and scuba gear beside a reef.',
  trips: 'Watercolour of a dive boat by a forested island.',
  contact: 'Watercolour of a message in a bottle floating near an island at sunset.',
}
export const shareSize = { width: 1200, height: 630 }

// A deployment alias, login callback or incoming Host header is not a public URL.
function publicOrigin() {
  const value = process.env.OKIM_PUBLIC_ORIGIN?.trim()
  if (!value) return
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.href !== url.origin + '/') return
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (local && process.env.VERCEL) return
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return
  return url.origin
}

export function publicMetadata(
  page: keyof typeof shareArt,
  copy: { title: string; description: string },
  tripSlug?: string,
): Metadata {
  const origin = publicOrigin()
  const path = page === 'home' ? '/' : '/' + page
  const url = origin && origin + path + (tripSlug ? '/' + encodeURIComponent(tripSlug) : '')
  const image = origin && { url: origin + '/share/' + page + '.jpg', alt: shareArt[page] }
  return {
    ...copy,
    alternates: url ? { canonical: url } : undefined,
    openGraph: {
      ...copy, type: 'website', siteName: 'Okim Dive', url,
      images: image ? [{ ...image, ...shareSize, type: 'image/jpeg' }] : undefined,
    },
    twitter: {
      ...copy, card: image ? 'summary_large_image' : 'summary',
      images: image ? [image] : undefined,
    },
  }
}
