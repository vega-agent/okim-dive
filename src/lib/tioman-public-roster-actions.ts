'use server'

import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import { readPublicRoster, submitPublicRoster, type RosterResponse } from './tioman-public-roster'
import { rosterLinkId } from './tioman-roster-link'

export async function openOrganiserRoster(token: string): Promise<RosterResponse> {
  try {
    const linkId = rosterLinkId(token)
    if (!linkId) return { status: 'unavailable' }
    if (!transactionDb) return { status: 'retry' }
    return await transactionDb.transaction((tx) => readPublicRoster(tx, linkId), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    })
  } catch {
    // Driver errors can contain the bound link or roster details.
    return { status: 'retry' }
  }
}

export async function confirmOrganiserRoster(token: string, entries: unknown): Promise<RosterResponse> {
  try {
    const linkId = rosterLinkId(token)
    if (!linkId) return { status: 'unavailable' }
    if (!transactionDb) return { status: 'retry' }
    const result = await transactionDb.transaction((tx) => submitPublicRoster(tx, linkId, entries))
    if (result.status === 'submitted') revalidatePath('/portal')
    return result
  } catch {
    return { status: 'retry' }
  }
}
