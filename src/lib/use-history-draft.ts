'use client'

import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { CheckoutGearDraft } from './diver-equipment'

type Draft = {
  fields: Record<string, string>
  equipment?: CheckoutGearDraft
  operationKey?: string
}

// Only an opaque identifier belongs in browser history. A fresh visit to the
// same URL must not inherit a different visitor's or departure's form.
const drafts = new Map<string, { scope: string; draft: Draft; expires: number; timer: number }>()
const lifetime = 30 * 60 * 1000

function remove(id: string) {
  window.clearTimeout(drafts.get(id)?.timer)
  drafts.delete(id)
}

export function clearHistoryDrafts() {
  drafts.forEach((_, id) => remove(id))
}

export function useHistoryDraft(scope: string, names: string[], restore: (draft: Draft) => void, active = true) {
  const entry = useRef('')
  const [initial, setInitial] = useState<Draft>()
  const resume = useEffectEvent((draft?: Draft) => {
    setInitial(draft)
    if (draft) restore(draft)
  })

  useLayoutEffect(() => {
    // A temporary checkout interruption unmounts the fields. Drop their old
    // initial values and re-read the latest unexpired draft when they return.
    const id = entry.current || history.state?.okimDraft
    const saved = active ? drafts.get(id) : undefined
    const current = saved && saved.scope === scope && saved.expires > Date.now() ? saved.draft : undefined
    if (current) entry.current = id
    // Browser history is only available after hydration. Restore before paint
    // so a returning guest never sees the sign-in step flash.
    resume(current)
  }, [scope, active])

  function update(changes: Partial<Draft>) {
    if (!entry.current) {
      const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
      try {
        history.replaceState({ ...history.state, okimDraft: id }, '')
      } catch {
        // A restricted history API must never prevent normal form submission.
        return
      }
      entry.current = id
    }
    const id = entry.current
    const previous = drafts.get(id)
    window.clearTimeout(previous?.timer)
    drafts.set(id, {
      scope,
      draft: { fields: {}, ...previous?.draft, ...changes },
      expires: Date.now() + lifetime,
      timer: window.setTimeout(() => remove(id), lifetime),
    })
  }

  function capture(form: HTMLFormElement) {
    // Never replay consent, declarations, policy versions or offer metadata.
    const data = new FormData(form)
    const fields: Record<string, string> = {}
    for (const name of names) {
      const value = data.get(name)
      if (typeof value === 'string') fields[name] = value
    }
    update({ fields })
  }

  function discard() {
    remove(entry.current)
    entry.current = ''
    setInitial(undefined)
  }

  return { initial, capture, update, discard }
}
