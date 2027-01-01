'use client'

import { clearHistoryDrafts } from '@/lib/use-history-draft'
import { useActionState, useEffect, useState } from 'react'
import styles from './account-sign-in.module.css'
import { useLocale } from '@/lib/use-locale'
import { enterCheckoutInvitation, requestJoin, signOutToJoin, verifyJoin } from '@/lib/registration-actions'

const notices: Record<string, [string, string]> = {
  unavailable: [
    'Check the invitation and email address, or ask Iris for a new link.',
    '请核对邀请链接和邮箱，或向 Iris 索取新链接。',
  ],
  invalid: [
    'Enter your own email and a preferred name of 2–200 characters.',
    '请输入自己的邮箱和 2 至 200 个字符的常用名。',
  ],
  closed: ['This invitation is closed. To join, ask Iris for a new link.', 'Iris 已关闭此邀请，请向她索取新链接。'],
  expired: ['This invitation has expired. To join, ask Iris for a new link.', '此邀请已过期，请向 Iris 索取新链接。'],
  full: [
    'All places on this invitation are used. To join, ask Iris for a new link.',
    '此邀请的会员名额已满，请向 Iris 索取新链接。',
  ],
  sent: ['Check your email for the verification link.', '请查看邮件并打开验证链接。'],
  nameTaken: ['That name is in use. Try adding a surname or initial.', '此名称已有人使用，请加上姓氏或首字母。'],
  wait: ['Please wait before requesting another email.', '请稍后再申请验证邮件。'],
  mailError: ['We couldn’t send the email. Try again shortly.', '邮件发送失败，请稍后重试。'],
  invalidProof: [
    'Open the link in your verification email or request a new email.',
    '请打开验证邮件中的链接，或重新申请验证邮件。',
  ],
  expiredProof: [
    'This verification email has expired. Request a new email from your invitation.',
    '验证邮件已过期，请通过邀请链接重新申请。',
  ],
  used: ['This email link has already been used. If you need help, contact Iris.', '此验证链接已使用。如需帮助，请联系 Iris。'],
  switchAccount: ['Sign out of this account to verify a different email.', '请先退出当前账户，再验证其他邮箱。'],
  ordinary: ['Use your usual sign-in link to continue.', '请使用常用账户登录。'],
  signedIn: ['You are already signed in.', '你已登录。'],
}

export function CheckoutInvitation({ slug }: { slug: string }) {
  const zh = useLocale() === 'zh'
  const [status, action, pending] = useActionState(enterCheckoutInvitation, '')
  return (
    <details>
      <summary>{zh ? '已有邀请链接？' : 'Have an invitation link?'}</summary>
      <form action={action} className="form-group">
        <input type="hidden" name="slug" value={slug} />
        <label>
          {zh ? 'My Okim 邀请链接' : 'My Okim invitation link'}
          <input type="url" name="link" required />
        </label>
        <button className="btn btn-secondary" disabled={pending}>
          {zh ? '打开邀请' : 'Open invitation'}
        </button>
        {status && (
          <p role="alert">{zh ? '请粘贴 Iris 分享的完整链接。' : 'Paste the full invitation link from Iris.'}</p>
        )}
      </form>
    </details>
  )
}

export default function RegistrationInvitation({
  invite = '',
  proof,
  slug = '',
  state = 'open',
  account,
  retryPath,
}: {
  invite?: string
  proof?: string
  slug?: string
  state?: string
  account?: string | null
  retryPath?: string
}) {
  const locale = useLocale()
  const zh = locale === 'zh'
  const [result, action, pending] = useActionState(proof === undefined ? requestJoin : verifyJoin, '')
  // Auth.js must receive a document navigation to set the database session cookie.
  useEffect(() => {
    if (result.startsWith('/api/auth/callback/resend?')) window.location.replace(result)
  }, [result])
  const status = result || state
  const notice = notices[status]
  const ended = ['full', 'expired', 'closed', 'used', 'expiredProof', 'invalidProof'].includes(status)
  const [preferredName, setPreferredName] = useState('')
  const [email, setEmail] = useState('')
  const canJoin = state === 'open' && !account
  const normalDestination = slug && /^[A-Za-z0-9_-]+$/.test(slug) ? '/book/' + slug : '/myokim'
  const destination = !account && normalDestination.startsWith('/book/') ? normalDestination + '?signIn=1#booking-email' : normalDestination
  return (
    <main className={styles.page} data-locale-managed>
      <div className={styles.card}>
        <div className={styles.diverArt} aria-hidden="true" />
        <section className={styles.panel}>
          <h1>{zh ? '加入 My Okim' : 'Join My Okim'}</h1>
          {account && (
            <p>
              {zh ? '当前账户' : 'Signed in as'} {account}
            </p>
          )}
          {!ended && (canJoin || proof !== undefined) && (
            <form action={action} className={styles.form}>
              {proof === undefined ? (
                <>
                  <p className={styles.intro}>
                    {zh
                      ? 'Iris 邀请你成为 My Okim 会员。请验证自己的邮箱。'
                      : 'Iris invited you to join My Okim. Verify your own email to become a member.'}
                  </p>
                  <input type="hidden" name="invite" value={invite} />
                  <input type="hidden" name="locale" value={locale} />
                  <input type="hidden" name="slug" value={slug} />
                  <div className={styles.joinField}>
                    <label>
                      {zh ? '常用名' : 'Preferred name'}
                      <input
                        name="name"
                        value={preferredName}
                        onChange={(e) => setPreferredName(e.target.value)}
                        autoComplete="nickname"
                        required
                        minLength={2}
                        maxLength={200}
                      />
                    </label>
                  </div>
                  <div className={styles.joinField}>
                    <label>
                      {zh ? '你的邮箱' : 'Your email'}
                      <input
                        name="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        type="email"
                        autoComplete="email"
                        required
                        maxLength={254}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <input type="hidden" name="proof" value={proof} />
              )}
              <button className={styles.submit} disabled={pending}>
                {proof === undefined
                  ? zh
                    ? '发送验证邮件'
                    : 'Send verification email'
                  : zh
                    ? '确认邮箱'
                    : 'Confirm email'}
              </button>
            </form>
          )}
          {notice && (
            <p role="status" className={styles.status}>
              {notice[zh ? 1 : 0]}
            </p>
          )}
          {retryPath && result && (!ended || status === 'expiredProof') && (
            <p>
              <a className={styles.returnLink} href={retryPath}>{zh ? '返回邀请' : 'Return to invitation'}</a>
            </p>
          )}
          <p>
            <a className={styles.returnLink} href={destination}>
              {account
                ? normalDestination.startsWith('/book/')
                  ? zh
                    ? '返回预订'
                    : 'Return to booking'
                  : zh
                    ? '进入 My Okim'
                    : 'Continue to My Okim'
                : zh
                  ? '已有账户？登录'
                  : 'Already a member? Sign in'}
            </a>
          </p>
          {account && (
            <form action={signOutToJoin} onSubmit={clearHistoryDrafts}>
              <input type="hidden" name="invite" value={invite} />
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="proof" value={proof ?? ''} />
              <button className="btn btn-secondary">
                {zh ? '退出并使用其他邮箱' : 'Sign out to use another email'}
              </button>
            </form>
          )}
        </section>
      </div>
    </main>
  )
}
