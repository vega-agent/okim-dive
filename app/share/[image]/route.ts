import { join } from 'node:path'
import sharp from 'sharp'
import { shareArt, shareSize } from '@/lib/public-metadata'

// Pre-render five JPEGs at build time. Share crawlers never need the image optimiser.
export const dynamic = 'force-static'
export const dynamicParams = false

export function generateStaticParams() {
  return Object.keys(shareArt).map(page => ({ image: page + '.jpg' }))
}

export async function GET(_request: Request, { params }: { params: Promise<{ image: string }> }) {
  const { image } = await params
  const page = Object.keys(shareArt).find(key => image === key + '.jpg')
  if (!page) return new Response(null, { status: 404 })
  const file = join(process.cwd(), 'public/assets/backgrounds/generated', page + '-hero-watercolor.webp')
  const jpeg = await sharp(file).resize(shareSize).jpeg({ quality: 82, mozjpeg: true }).toBuffer()
  return new Response(new Uint8Array(jpeg), { headers: { 'Content-Type': 'image/jpeg' } })
}
