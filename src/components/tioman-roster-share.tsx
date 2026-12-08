'use client'

import { useState } from 'react'
import type { Locale } from '@/lib/use-locale'

export default function TiomanRosterShare({ url, locale }: { url: string; locale: Locale }) {
  const t = (en: string, zh: string) => (locale === 'zh' ? zh : en)
  const [feedback, setFeedback] = useState<'copied' | 'manual' | null>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setFeedback('copied')
    } catch {
      setFeedback('manual')
    }
  }
  async function share() {
    if (!navigator.share) {
      setFeedback('manual')
      return
    }
    try {
      await navigator.share({ title: t('Your Tioman group roster', '你的刁曼岛团组名单'), url })
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) setFeedback('manual')
    }
  }
  return (
    <div>
      <div className="portal-trip-actions">
        <button type="button" className="btn btn-primary btn-compact" onClick={copy}>
          {t('Copy roster link', '复制名单链接')}
        </button>
        <button type="button" className="btn btn-secondary btn-compact" onClick={share}>
          {t('Share roster link', '分享名单链接')}
        </button>
        {feedback === 'copied' && <span role="status">{t('Copied', '已复制')}</span>}
      </div>
      <details key={feedback === 'manual' ? 'manual' : 'url'} open={feedback === 'manual' || undefined}>
        <summary>{t('Organiser roster link', '联系人专用名单链接')}</summary>
        <input
          aria-label={t('Organiser roster link', '联系人专用名单链接')}
          readOnly
          value={url}
          style={{ width: '100%', minWidth: 0 }}
          onFocus={(event) => event.currentTarget.select()}
        />
      </details>
    </div>
  )
}
