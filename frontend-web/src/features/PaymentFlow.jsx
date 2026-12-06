import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../services/api'
import { Dialog, Failure } from '../components/shared'
import { Spinner } from '../components/fields'
import { date, keyOf, label, money } from '../components/format'
import { clearPayment } from '../services/pendingPayment'

const FINAL_FAILURES = ['failed', 'expired', 'cancelled']
const POLL_MS = 5000
const POLL_LIMIT = 12

// Amount, date, offer and shop of a confirmed payment (best effort).
async function paymentDetails(paymentId, reservationId) {
  const [payment, reservations] = await Promise.allSettled([api.payment(paymentId), api.myReservations()])
  const paid = payment.status === 'fulfilled' ? payment.value?.data ?? {} : {}
  const list = reservations.status === 'fulfilled' && Array.isArray(reservations.value?.data) ? reservations.value.data : []
  const reservation = list.find(item => keyOf(item) === (paid.reservationId ?? reservationId)) ?? {}
  return {
    amount: paid.amount ?? reservation.totalPrice,
    paidAt: paid.paidAt ?? new Date().toISOString(),
    reservationId: paid.reservationId ?? reservationId,
    offerName: reservation.offerName,
    shopName: reservation.shopName,
  }
}

// --------------------------------------------------
// Back from DHMAD: ask the backend for the real status of the payment.
// Coming back is never a proof of payment.
// --------------------------------------------------

export function PaymentReturn({ record, onPaid, onViewReservation, onHome, onClose }) {
  const [state, setState] = useState({ phase: 'checking' })
  const busy = useRef(false)
  const polls = useRef(0)
  const started = useRef(null)
  // Latest callback without re-creating `check` (no repeated verifications).
  const paidCallback = useRef(onPaid)
  useEffect(() => { paidCallback.current = onPaid })

  const check = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setState(current => ({ ...current, checking: true }))
    try {
      const response = await api.verifyPayment(record.paymentId)
      const result = response?.data ?? {}
      if (result.status === 'paid') {
        const details = await paymentDetails(record.paymentId, record.reservationId)
        clearPayment()
        setState({ phase: 'paid', details })
        paidCallback.current?.()
      } else if (FINAL_FAILURES.includes(result.status)) {
        clearPayment()
        setState({ phase: 'failed', status: result.status })
      } else {
        setState({ phase: 'pending' })
      }
    } catch (error) {
      const status = error.response?.status
      if (status === 403 || status === 404) {
        // Not a payment of this student (or gone): nothing more to check.
        clearPayment()
        setState({ phase: 'failed', message: errorMessage(error) })
      } else {
        // Network or server problem: keep the payment to check it again.
        setState({ phase: 'error', message: errorMessage(error) })
      }
    } finally {
      busy.current = false
    }
  }, [record])

  // First check as soon as the student is back (once per payment).
  useEffect(() => {
    if (started.current === record.paymentId) return
    started.current = record.paymentId
    queueMicrotask(() => { void check() })
  }, [record, check])

  // DHMAD may confirm a few seconds later: check again for about a minute.
  useEffect(() => {
    if (state.phase !== 'pending' || state.checking || polls.current >= POLL_LIMIT) return
    const timer = setTimeout(() => { polls.current += 1; void check() }, POLL_MS)
    return () => clearTimeout(timer)
  }, [state, check])

  if (state.phase === 'paid') {
    return <PaymentSuccess details={state.details} onClose={onClose}
      onView={() => onViewReservation(state.details.reservationId)} onHome={onHome} />
  }

  const failed = state.phase === 'failed'
  return <Dialog title="Retour du paiement" onClose={onClose}>
    <div className="cs-payment-state" aria-live="polite">
      {state.phase === 'checking' && <>
        <span className="cs-state-icon is-wait" aria-hidden="true"><Spinner /></span>
        <h3>Vérification de votre paiement…</h3>
        <p className="cs-muted">Nous demandons le statut réel du paiement à DHMAD.</p>
      </>}
      {state.phase === 'pending' && <>
        <span className="cs-state-icon is-wait" aria-hidden="true">⏳</span>
        <h3>Paiement en attente de confirmation</h3>
        <p className="cs-muted">DHMAD n’a pas encore confirmé ce paiement. Cette page vérifie à nouveau automatiquement.</p>
      </>}
      {failed && <>
        <span className="cs-state-icon is-error" aria-hidden="true">!</span>
        <h3>{state.status === 'cancelled' ? 'Paiement annulé' : state.status === 'expired' ? 'Lien de paiement expiré' : 'Le paiement n’a pas abouti'}</h3>
        <p className="cs-muted">{state.message || 'Aucun montant n’a été confirmé. Vous pouvez revenir à votre réservation et relancer le paiement.'}</p>
      </>}
      {state.phase === 'error' && <>
        <span className="cs-state-icon is-error" aria-hidden="true">!</span>
        <h3>Vérification impossible pour le moment</h3>
        <Failure message={state.message} />
      </>}
    </div>
    <div className="cs-actions">
      {['pending', 'error'].includes(state.phase) && <button type="button" className="cs-primary"
        disabled={state.checking} onClick={() => { polls.current = 0; void check() }}>
        {state.checking && <Spinner />}Vérifier à nouveau
      </button>}
      {(failed || state.phase === 'pending') && <button type="button"
        onClick={() => onViewReservation(record.reservationId)}>Revenir à ma réservation</button>}
      <button type="button" onClick={onClose}>Fermer</button>
    </div>
  </Dialog>
}

// --------------------------------------------------
// Success screen: shown only after the backend confirmed the payment.
// --------------------------------------------------

const CONFETTI = Array.from({ length: 14 }, (_, index) => index)

export function PaymentSuccess({ details, onView, onHome, onClose, inline = false }) {
  const content = <div className="cs-success-screen">
    <div className="cs-confetti" aria-hidden="true">
      {CONFETTI.map(index => <i key={index} style={{ '--i': index }} />)}
    </div>
    <svg className="cs-check" viewBox="0 0 52 52" aria-hidden="true">
      <circle cx="26" cy="26" r="24" />
      <path d="M15 27l7 7 15-16" />
    </svg>
    <h3>Paiement effectué avec succès !</h3>
    <p className="cs-muted">Votre réservation est confirmée. Merci de contribuer à la lutte contre le gaspillage alimentaire !</p>
    <dl className="cs-receipt">
      <div><dt>Montant payé</dt><dd>{money(Number(details.amount))}</dd></div>
      <div><dt>Référence de réservation</dt><dd>{details.reservationId}</dd></div>
      <div><dt>Date du paiement</dt><dd>{date(details.paidAt)}</dd></div>
      {details.offerName && <div><dt>Offre</dt><dd>{details.offerName}</dd></div>}
      {details.shopName && <div><dt>Commerçant</dt><dd>{details.shopName}</dd></div>}
      <div><dt>Statut du paiement</dt><dd><span className="cs-pill is-success">Payé</span></dd></div>
    </dl>
    <div className="cs-actions cs-success-actions">
      {onView && <button type="button" className="cs-primary" onClick={onView}>Voir ma réservation</button>}
      {onHome && <button type="button" onClick={onHome}>Retour à mon espace étudiant</button>}
    </div>
  </div>
  return inline ? content : <Dialog title="Paiement confirmé" onClose={onClose}>{content}</Dialog>
}

// --------------------------------------------------
// Pickup QR code of a paid reservation. The image comes from the backend,
// which checks the owner and the payment; it is the same code every time.
// --------------------------------------------------

const QR_IMAGE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/

export function PickupQr({ reservation, onDetails }) {
  const reference = keyOf(reservation)
  const [qr, setQr] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [large, setLarge] = useState(false)
  const requested = useRef(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await api.qr(reference)
      const image = response?.data?.qrCode
      if (!QR_IMAGE.test(image ?? '')) throw new Error('QR Code invalide.')
      setQr(image)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setLoading(false)
    }
  }, [reference])

  useEffect(() => {
    if (requested.current === reference) return
    requested.current = reference
    queueMicrotask(() => { void load() })
  }, [reference, load])

  return <section className="cs-qr-panel" aria-labelledby={`qr-${reference}`}>
    <h3 id={`qr-${reference}`}>Mon QR Code de récupération</h3>
    <p className="cs-muted">Présentez ce code au commerçant au moment du retrait.</p>
    <div className="cs-qr-frame">
      {qr ? <img className="cs-qr" src={qr} alt="QR Code de récupération à présenter au commerçant" />
        : loading ? <div className="cs-qr-placeholder" role="status"><Spinner />Préparation du QR Code…</div>
          : <div className="cs-qr-placeholder">QR Code indisponible</div>}
    </div>
    <dl className="cs-receipt is-compact">
      <div><dt>Référence</dt><dd>{reference}</dd></div>
      {reservation.offerName && <div><dt>Offre</dt><dd>{reservation.offerName}</dd></div>}
      {reservation.shopName && <div><dt>Commerçant</dt><dd>{reservation.shopName}</dd></div>}
      <div><dt>Paiement</dt><dd><span className="cs-pill is-success">{label(reservation.paymentStatus)}</span></dd></div>
      <div><dt>Récupération</dt><dd><span className="cs-pill">{reservation.status === 'completed' ? 'Récupérée' : 'En attente de retrait'}</span></dd></div>
    </dl>
    <Failure message={error} />
    <div className="cs-actions">
      {error && <button type="button" onClick={() => void load()}>Réessayer</button>}
      <button type="button" className="cs-primary" disabled={!qr} onClick={() => setLarge(true)}>Afficher mon QR Code</button>
      {qr ? <a className="cs-button" href={qr} download={`campussave-qr-${reference}.png`}>Télécharger mon QR Code</a>
        : <button type="button" disabled>Télécharger mon QR Code</button>}
      {onDetails && <button type="button" onClick={onDetails}>Voir les détails de ma réservation</button>}
    </div>
    {large && qr && <Dialog title="Mon QR Code de récupération" onClose={() => setLarge(false)}>
      <div className="cs-qr-large">
        <img src={qr} alt="QR Code de récupération en grand format" />
        <p>Référence {reference}</p>
        <p className="cs-muted">Augmentez la luminosité de votre écran pour faciliter le scan.</p>
      </div>
    </Dialog>}
  </section>
}
