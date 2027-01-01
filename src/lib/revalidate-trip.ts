import { revalidatePath } from 'next/cache'

export function revalidateTrip(slug?: string) {
  revalidatePath('/portal')
  revalidatePath('/trips')
  revalidatePath('/contact')
  if (slug) {
    revalidatePath(`/trips/${slug}`)
    revalidatePath(`/book/${slug}`)
  }
}
