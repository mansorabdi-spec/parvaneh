import { api } from './api.js'

export function isRenewalOperation(name) {
  return String(name || '').includes('تمدید')
}

export function renewalCompletionPath(kind, requestId) {
  return `/licenses/${kind}/facilitated-renewal/${requestId}`
}

export function renewalPaymentPath(trackingNo, requestId) {
  return `/payment?trackingNo=${encodeURIComponent(trackingNo)}&requestId=${requestId}`
}

export function completionPathForDraft(draft) {
  if (!draft?.isRenewal || draft.completionStatus !== 'Incomplete') return null
  const kind = draft.licenseKind === 'Employment' ? 'employment' : 'activity'
  if (draft.status === 'PaidAwaitingCompletion') return renewalCompletionPath(kind, draft.requestId)
  if (draft.status === 'Pending' || draft.status === 'AwaitingPayment') {
    return renewalPaymentPath(draft.trackingNo, draft.requestId)
  }
  return null
}

export async function loadRenewalForCompletion(requestId) {
  const { data } = await api.get(`/api/issue/facilitated/requests/${requestId}`)
  if (!data?.isRenewal) throw new Error('این پرونده تمدید تسهیل‌شده نیست')
  if (data.completionStatus === 'Submitted') throw new Error('این پرونده قبلاً برای بررسی ارسال شده است')
  if (data.status !== 'PaidAwaitingCompletion') throw new Error('تکمیل پرونده پس از پرداخت مبلغ تمدید امکان‌پذیر است')
  return data
}

export async function submitRenewalForReview(requestId, finalDescription) {
  const { data } = await api.post(`/api/issue/facilitated/requests/${requestId}/submit`, { finalDescription })
  return data?.message || 'پرونده برای بررسی ارسال شد'
}
