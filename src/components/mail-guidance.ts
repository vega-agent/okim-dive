'use client'

type Copy = (en: string, zh: string) => string

export function mailGuidance(status: string, t: Copy, canRetry = true) {
  switch (status) {
    case 'accepted':
      return t('Accepted by email provider', '邮件服务已接收')
    case 'suppressed':
      return t('Email suppressed', '邮件发送已关闭')
    case 'pending':
      return t('Pending', '待发送')
    case 'linked':
      return t('Account linked, invitation unnecessary', '已关联账户，无需发送邀请')
    case 'check_email':
      return t('Check the diver’s email', '请核对潜水员邮箱')
    case 'not_sent':
      if (!canRetry) return t('Not sent', '邮件未发送')
      return t('Not sent. Check the email settings and address.', '邮件未发送。请核对邮件设置和收件地址。')
    case 'throttled':
    case 'rate_limited':
      if (!canRetry) return t('Send limit reached at the time.', '当时已达发送上限。')
      return t('Send limit reached. Try again later.', '已达发送上限，请稍后再试。')
    default:
      return t(
        'Delivery unconfirmed. Check delivery in the original provider’s logs.',
        '发送结果待确认。请查看原邮件服务商的记录，核实发送结果。',
      )
  }
}

export function canSendMail(status: string, allowCopies = false) {
  return (
    ['pending', 'not_sent', 'rate_limited', 'throttled'].includes(status) ||
    (allowCopies && ['accepted', 'suppressed', 'check_email'].includes(status))
  )
}
