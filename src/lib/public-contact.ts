import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { settings } from '@/db/schema'

export const publicWhatsAppKey = 'public_whatsapp'
export const internationalPhone = /^\+[1-9]\d{6,14}$/

export const socialLinks = {
  instagram: 'https://www.instagram.com/okim_dive',
  facebook: 'https://www.facebook.com/people/OKIM-Dive/61578882252925/',
  xiaohongshu: 'https://xhslink.cn/m/9TfIoxN1yFp',
}

export async function readPublicWhatsApp() {
  if (!db) return null
  try {
    const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, publicWhatsAppKey))
    const number = row?.value.number
    return typeof number === 'string' && internationalPhone.test(number) ? number : null
  } catch {
    console.error('[contact] Public WhatsApp setting unavailable.')
    return null
  }
}
