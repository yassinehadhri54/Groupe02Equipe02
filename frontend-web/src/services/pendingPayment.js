// Payment being made at DHMAD. Remembered in this browser just before the
// redirect, so the result can be checked when the student comes back, even
// after a page refresh. It holds identifiers only; the backend decides.

const PENDING_KEY = 'campussave_pending_payment'
const PENDING_MAX_AGE = 24 * 3600 * 1000

export function rememberPayment(paymentId, reservationId) {
  localStorage.setItem(PENDING_KEY, JSON.stringify({ paymentId, reservationId, at: Date.now() }))
}

export function pendingPayment() {
  try {
    const record = JSON.parse(localStorage.getItem(PENDING_KEY))
    if (typeof record?.paymentId === 'string' && record.paymentId && Date.now() - Number(record.at) < PENDING_MAX_AGE) {
      return record
    }
  } catch { /* unreadable: forget it */ }
  localStorage.removeItem(PENDING_KEY)
  return null
}

export function clearPayment() {
  localStorage.removeItem(PENDING_KEY)
}
