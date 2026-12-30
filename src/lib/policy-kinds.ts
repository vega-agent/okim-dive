export const POLICY_KINDS = ['refund', 'privacy', 'terms'] as const
export type PolicyKind = typeof POLICY_KINDS[number]

// This acknowledgment matches the scheduled-trip refund calculation. Show the same wording during policy review.
export const depositAcknowledgment = ['I understand that paid deposits are retained if I withdraw, miss a payment and my booking is cancelled, or do not attend. If Okim cancels, or I decline a postponement, all paid amounts are refundable.', '我明白，若我退出、因未付款而被取消预订或未出席，已付订金将不予退还。若 Okim 取消行程，或我不接受改期，所有已付款项均可退还。'] as const

export const diverDeclaration = [
  'You are responsible for giving true, complete and accurate information at registration. Okim Dive relies on it for trip planning and safety. Tell Okim Dive immediately if anything changes.',
  '你须确保登记时提供的资料真实、完整、准确。Okim Dive 会根据这些资料规划行程并安排安全措施。如有任何变更，请立即告知 Okim Dive。',
] as const
