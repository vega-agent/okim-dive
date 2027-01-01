'use client'

import Link from 'next/link'
import { pick, useLocale } from '@/lib/use-locale'
import styles from './trip-unavailable.module.css'

export default function TripUnavailable() {
  const locale = useLocale()
  return (
    <main className={`ocean-journey ${styles.page}`} data-locale-managed>
      <section className="trips-section">
        <div className="container">
          <div className="intro-content trip-planning-note">
            <h1 className="section-title">{pick(locale, 'This trip is unavailable', '此行程无法查看')}</h1>
            <Link href="/trips" className="btn btn-primary">{pick(locale, 'View current trips', '查看最新行程')}</Link>
          </div>
        </div>
      </section>
    </main>
  )
}
