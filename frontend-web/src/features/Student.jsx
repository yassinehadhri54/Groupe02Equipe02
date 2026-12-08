
import { useCallback, useState } from 'react'
import { api } from '../services/api'
import { useAction, useResource } from '../hooks/useResource'
import { ChangePassword } from './Account'
import {
  Card,
  Confirm,
  Dialog,
  Empty,
  Failure,
  OfferSummary,
  ReservationSummary,
  Resource
} from '../components/shared'
import { date, keyOf, money, offerState } from '../components/format'
import { PaymentSuccess, PickupQr } from './PaymentFlow'
import { clearPayment, rememberPayment } from '../services/pendingPayment'

// A paid reservation that is not picked up, cancelled or refused has a QR code.
const hasPickupQr = item => item.paymentStatus === 'paid' && ['confirmed', 'pending'].includes(item.status)

export function Catalog({ user, shopId, login, onReserved, initialFilters }) {
  const [filters, setFilters] = useState(() => initialFilters ?? {})
  const [selection, setSelection] = useState(null)

  const load = useCallback(
    () => api.catalog({ ...filters, shopId }),
    [filters, shopId]
  )

  const state = useResource(load)

  function search(event) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)

    setFilters(
      Object.fromEntries(
        [...fields].filter(([, value]) => String(value).trim())
      )
    )
  }

  return (
    <section className="offers" id="offres">
      <div className="section-heading">
        <h2>Offres disponibles</h2>
        <p>Réserve à prix réduit et récupère ton panier sur le campus.</p>
      </div>

      <form className="cs-filters" onSubmit={search}>
        <label>
          Recherche
          <input name="q" placeholder="Produit ou commerce" type="search" defaultValue={initialFilters?.q ?? ''} />
        </label>

        <label>
          Catégorie
          <input name="category" placeholder="Toutes les catégories" defaultValue={initialFilters?.category ?? ''} />
        </label>

        <label>
          Prix maximum (DT)
          <input name="maxPrice" type="number" min="0" step=".01" />
        </label>

        <label>
          Type
          <select name="type" defaultValue={initialFilters?.type ?? ''}>
            <option value="">Tous</option>
            <option value="standard">Classique</option>
            <option value="surprise_basket">Panier surprise</option>
          </select>
        </label>

        <button className="cs-primary">Filtrer</button>
      </form>

      <Resource state={state}>
        {result => {
          const offers = (result.data ?? []).filter(
            offer => offerState(offer) === 'available'
          )

          return offers.length ? (
            <div className="cs-grid">
              {offers.map(offer => (
                <OfferSummary
                  key={keyOf(offer)}
                  offer={offer}
                  onOpen={() => setSelection(keyOf(offer))}
                />
              ))}
            </div>
          ) : (
            <Empty>Aucune offre disponible pour ces critères.</Empty>
          )
        }}
      </Resource>

      {selection && (
        <OfferDetail
          id={selection}
          user={user}
          login={login}
          close={() => setSelection(null)}
          onReserved={item => {
            void state.reload()
            onReserved(item)
          }}
        />
      )}
    </section>
  )
}

// Also used by Campus Radar (same reservation workflow).
export function OfferDetail({ id, user, login, close, onReserved }) {
  const load = useCallback(() => api.offer(id), [id])
  const state = useResource(load)
  const action = useAction()

  const [quantity, setQuantity] = useState('1')
  const [receipt, setReceipt] = useState(null)

  return (
    <Dialog
      title="Détail de l'offre"
      onClose={() => {
        if (!action.pending) close()
      }}
    >
      {receipt ? (
        <>
          <p role="status">Réservation créée.</p>
          <ReservationSummary reservation={receipt} />
          <button onClick={close}>Continuer</button>
        </>
      ) : (
        <Resource state={state}>
          {({ data: offer }) => (
            <>
              <OfferSummary offer={offer} />
              <p>{offer.description}</p>
              <p>
                Retrait : {date(offer.pickupStart)} – {date(offer.pickupEnd)}
              </p>

              {offer.offerType === 'surprise_basket' && (
                <div>
                  <p>
                    Contenu indicatif :{' '}
                    {offer.basketItems?.join(', ') || 'Non renseigné'}
                  </p>
                  <p>
                    Informations alimentaires : {offer.foodInfo || 'Non renseigné'}
                  </p>
                  <p>
                    Allergènes : {offer.allergenInfo || 'Non renseignés'}
                  </p>
                </div>
              )}

              <Failure message={action.error} />

              {offerState(offer) !== 'available' ||
              !(offer.availableQuantity > 0) ? (
                <Empty>Offre indisponible.</Empty>
              ) : user?.role === 'student' ? (
                <form
                  onSubmit={event => {
                    event.preventDefault()

                    void action.run(async () => {
                      const { data } = await api.reserve({
                        offerId: id,
                        quantity: Number(quantity)
                      })

                      const item = {
                        offerName: offer.name,
                        pickupStart: offer.pickupStart,
                        pickupEnd: offer.pickupEnd,
                        ...data
                      }

                      setReceipt(item)
                      onReserved(item)
                    })
                  }}
                >
                  <label>
                    Quantité
                    <input
                      type="number"
                      value={quantity}
                      min="1"
                      max={offer.availableQuantity}
                      required
                      onChange={event => setQuantity(event.target.value)}
                    />
                  </label>

                  <p>
                    Total :{' '}
                    <strong>
                      {quantity
                        ? money(Number(quantity) * offer.discountPrice)
                        : '—'}
                    </strong>
                  </p>

                  <button
                    className="cs-primary"
                    disabled={action.pending}
                  >
                    Confirmer la réservation
                  </button>
                </form>
              ) : (
                <button
                  onClick={() => {
                    close()
                    login()
                  }}
                >
                  Se connecter pour réserver
                </button>
              )}
            </>
          )}
        </Resource>
      )}
    </Dialog>
  )
}

// focusId: reservation to open right away (e.g. "Voir ma réservation" after a payment).
export function StudentReservations({ focusId = null, onFocusDone }) {
  const state = useResource(api.myReservations)

  const [chosen, setChosen] = useState(null)
  const [cancel, setCancel] = useState(null)
  const focused = focusId && Array.isArray(state.data?.data)
    ? state.data.data.find(item => keyOf(item) === focusId) ?? null
    : null
  const selection = chosen ?? focused
  const setSelection = item => {
    setChosen(item)
    if (!item) onFocusDone?.()
  }

  return (
    <section>
      <h2>Mes réservations</h2>

      <button
        onClick={state.reload}
        disabled={state.pending}
      >
        Actualiser les réservations
      </button>

      <Resource state={state}>
        {({ data }) =>
          data?.length ? (
            <div className="cs-grid">
              {[...data]
                .sort(
                  (a, b) =>
                    new Date(b.createdAt) - new Date(a.createdAt)
                )
                .map(item => (
                  <Card key={keyOf(item)} className={hasPickupQr(item) ? 'cs-card-ready' : ''}>
                    {hasPickupQr(item) && <span className="cs-pill is-success">Prête pour le retrait</span>}
                    <ReservationSummary reservation={item} />

                    <div className="cs-actions">
                      <button onClick={() => setSelection(item)}>
                        Voir la réservation
                      </button>

                      {hasPickupQr(item) && (
                        <button className="cs-primary" onClick={() => setSelection(item)}>
                          Mon QR Code
                        </button>
                      )}

                      {item.status === 'pending' &&
                        !['paid', 'pending', 'processing'].includes(
                          item.paymentStatus
                        ) && (
                          <button onClick={() => setCancel(item)}>
                            Annuler la réservation
                          </button>
                        )}
                    </div>
                  </Card>
                ))}
            </div>
          ) : (
            <Empty>Vous n’avez encore aucune réservation.</Empty>
          )
        }
      </Resource>

      {selection && (
        <ReservationDetail
          key={keyOf(selection)}
          item={selection}
          close={() => {
            setSelection(null)
            void state.reload()
          }}
          onRefresh={() => void state.reload()}
        />
      )}

      {cancel && (
        <Confirm
          title="Annuler cette réservation ?"
          onClose={() => setCancel(null)}
          submitLabel="Confirmer l’annulation"
          onConfirm={async () => {
            await api.cancel(keyOf(cancel))
            void state.reload()
          }}
        >
          <ReservationSummary reservation={cancel} />
        </Confirm>
      )}
    </section>
  )
}

function ReservationDetail({ item, close, onRefresh }) {
  const action = useAction()

  const [pay, setPay] = useState(false)
  // Set only after the backend confirmed the payment.
  const [success, setSuccess] = useState(null)
  const [details, setDetails] = useState(false)

  function handlePaid(result = {}) {
    setSuccess({
      amount: result.amount ?? item.totalPrice,
      paidAt: result.paidAt ?? new Date().toISOString(),
      reservationId: keyOf(item),
      offerName: item.offerName,
      shopName: item.shopName,
    })
    onRefresh()
  }

  // Once paid, the payment confirms the reservation (backend rule).
  const current = success ? { ...item, paymentStatus: 'paid', status: 'confirmed' } : item

  return (
    <Dialog
      title="Détail de la réservation"
      onClose={() => {
        if (!action.pending) close()
      }}
    >
      {success && <PaymentSuccess inline details={success} />}

      {hasPickupQr(current) && (
        <PickupQr reservation={current} onDetails={() => setDetails(value => !value)} />
      )}

      {(!hasPickupQr(current) || details) && <ReservationSummary reservation={current} />}

      {current.status === 'completed' && (
        <p className="cs-success" role="status">
          Commande récupérée{Number.isFinite(item.ecoPointsEarned) && item.ecoPointsEarned > 0
            ? ` · +${item.ecoPointsEarned} EcoPoints` : ''}. Merci pour votre geste anti-gaspillage !
        </p>
      )}

      {item.status === 'pending' &&
        ['unpaid', 'pending', 'processing', 'failed'].includes(
          item.paymentStatus
        ) &&
        !success && (
          <>
            <button
              className="cs-primary"
              onClick={() => setPay(value => !value)}
            >
              {pay ? 'Masquer le paiement' : 'Procéder au paiement'}
            </button>

            {pay && (
              <PaymentPanel
                id={keyOf(item)}
                action={action}
                onPaid={handlePaid}
              />
            )}
          </>
        )}

      <Failure message={action.error} />
    </Dialog>
  )
}

function PaymentPanel({ id, action, onPaid }) {
  const mode = useResource(api.paymentConfig)

  return (
    <Resource state={mode}>
      {({ data }) => {
        if (data?.mode === 'sandbox') {
          return (
            <DhmadSandboxPayment
              id={id}
              action={action}
              onPaid={onPaid}
            />
          )
        }

        if (data?.mode === 'mock') {
          return (
            <MockPayment
              id={id}
              action={action}
              onPaid={onPaid}
            />
          )
        }

        return (
          <Empty>
            Mode de paiement indisponible. Vérifiez la configuration du serveur.
          </Empty>
        )
      }}
    </Resource>
  )
}

function DhmadSandboxPayment({ id, action, onPaid }) {
  const payments = useResource(api.myPayments)
  const [message, setMessage] = useState('')

  async function startPayment() {
    setMessage('')

    const response = await api.initiatePayment(id)
    const payment = response?.data

    if (
      payment?.mode !== 'sandbox' ||
      !payment?.paymentId ||
      !payment?.payUrl
    ) {
      throw new Error('Le lien de paiement DHMAD est indisponible.')
    }

    // Checked with the backend when the student comes back (even after a refresh).
    rememberPayment(payment.paymentId, id)
    window.location.assign(payment.payUrl)
  }

  return (
    <Resource state={payments}>
      {({ data }) => {
        const paymentList = Array.isArray(data)
          ? data
          : []

        const matchingPayments = paymentList.filter(
          payment => payment.reservationId === id
        )

        const payment = matchingPayments.length
          ? matchingPayments[matchingPayments.length - 1]
          : null

        async function verify() {
          setMessage('')

          if (!payment?.paymentId) {
            throw new Error(
              'Aucun paiement associé à cette réservation.'
            )
          }

          const response = await api.verifyPayment(payment.paymentId)
          const result = response?.data

          if (result?.status === 'paid') {
            clearPayment()
            onPaid({ amount: payment.amount })
            void payments.reload()
          } else {
            setMessage(
              result?.message ||
                'Le paiement n’est pas encore confirmé. Réessayez dans un instant.'
            )
            void payments.reload()
          }
        }

        return (
          <div className="cs-actions">
            <p>
              Paiement sécurisé via DHMAD Sandbox. Vous serez redirigé
              vers la page de paiement de test.
            </p>

            <button
              className="cs-primary"
              disabled={action.pending}
              onClick={() => action.run(startPayment)}
            >
              {payment?.status === 'pending'
                ? 'Continuer vers DHMAD'
                : 'Payer avec DHMAD Sandbox'}
            </button>

            {payment?.paymentId &&
              payment.status !== 'paid' &&
              payment.status !== 'failed' && (
              <button
                disabled={action.pending}
                onClick={() => action.run(verify)}
              >
                Vérifier mon paiement
              </button>
            )}

            {payment?.status === 'paid' && (
              <p role="status">
                Paiement déjà confirmé. Votre réservation est confirmée :
                actualisez vos réservations pour afficher votre QR Code.
              </p>
            )}

            {message && <p role="status">{message}</p>}

            <Failure message={action.error} />
          </div>
        )
      }}
    </Resource>
  )
}

function MockPayment({ id, onPaid, action }) {
  const mode = useResource(api.paymentConfig)

  const [paymentId, setPaymentId] = useState('')
  const [uncertain, setUncertain] = useState(false)

  async function pay() {
    let key = paymentId

    try {
      if (!key) {
        const response = await api.initiatePayment(id)
        const payment = response?.data

        if (payment?.mode !== 'mock' || !payment?.paymentId) {
          throw new Error('Paiement Mock indisponible.')
        }

        key = payment.paymentId
        setPaymentId(key)
      }

      const response = await api.confirmPayment(key)
      const result = response?.data

      if (result?.status !== 'paid') {
        throw new Error('Le paiement n’a pas été confirmé.')
      }

      onPaid()
    } catch (error) {
      if (
        !error.response ||
        error.response.status >= 500 ||
        error.response.status === 409
      ) {
        setUncertain(true)
      }

      throw error
    }
  }

  return (
    <Resource state={mode}>
      {({ data }) =>
        data?.mode === 'mock' ? (
          <div className="cs-actions">
            {!uncertain && (
              <button
                className="cs-primary"
                disabled={action.pending}
                onClick={() => action.run(pay)}
              >
                Confirmer le paiement simulé
              </button>
            )}

            {uncertain && paymentId && (
              <button
                disabled={action.pending}
                onClick={() =>
                  action.run(async () => {
                    const response = await api.payment(paymentId)
                    const payment = response?.data

                    if (
                      payment?.status === 'paid' ||
                      payment?.status === 'success'
                    ) {
                      onPaid()
                    } else if (
                      payment?.status === 'pending' &&
                      payment?.mode === 'mock'
                    ) {
                      setUncertain(false)
                    }
                  })
                }
              >
                Vérifier le statut du paiement
              </button>
            )}
          </div>
        ) : (
          <Empty>
            Paiement indisponible : le serveur doit être configuré en mode Mock.
          </Empty>
        )
      }
    </Resource>
  )
}

export function Profile({ onSaved }) {
  const state = useResource(api.profile)
  const action = useAction()

  const [saved, setSaved] = useState(false)

  return (
    <section>
      <h2>Mon profil</h2>

      <Resource state={state}>
        {({ user }) => (
          <Card>
            <p>{user.email}</p>

            <form
              onSubmit={event => {
                event.preventDefault()

                const data = Object.fromEntries(
                  new FormData(event.currentTarget)
                )

                if (!data.phone.trim()) delete data.phone

                void action.run(async () => {
                  const result = await api.updateProfile(data)
                  onSaved(result.user)
                  setSaved(true)
                })
              }}
            >
              <label>
                Nom complet
                <input
                  name="fullName"
                  defaultValue={user.fullName ?? user.name}
                  required
                />
              </label>

              <label>
                Téléphone
                <input
                  name="phone"
                  type="tel"
                  defaultValue={user.phone}
                />
              </label>

              <label>
                URL de la photo
                <input
                  name="photoURL"
                  type="url"
                  defaultValue={user.photoURL}
                />
              </label>

              <Failure message={action.error} />

              {saved && <p role="status">Profil enregistré.</p>}

              <button
                className="cs-primary"
                disabled={action.pending}
              >
                Enregistrer le profil
              </button>
            </form>
          </Card>
        )}
      </Resource>

      <ChangePassword />
    </section>
  )
}

