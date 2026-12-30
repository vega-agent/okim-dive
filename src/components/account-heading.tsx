'use client'

import { clearHistoryDrafts } from '@/lib/use-history-draft'
import { logOut } from '@/lib/logout-action'

export default function AccountHeading({ title, logoutLabel }: { title: string; logoutLabel: string }) {
  return <div className="account-heading">
    <h1>{title}</h1>
    <form action={logOut} onSubmit={clearHistoryDrafts}>
      <button type="submit" className="btn btn-secondary">{logoutLabel}</button>
    </form>
  </div>
}
