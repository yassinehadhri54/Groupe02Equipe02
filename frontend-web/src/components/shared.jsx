import { useEffect, useRef } from 'react'
import { useAction } from '../hooks/useResource'
import Icon from './Icon'

import { date, keyOf, label, money, offerState } from './format'

export function Failure({ message }) {
  return message ? <p className="cs-error" role="alert">{message}</p> : null
}
export function Resource({ state, children }) {
  if (state.pending) return <div className="cs-loading cs-resource-loading" role="status">
    <span className="cs-visually-hidden">Chargement…</span>
    <span className="cs-skeleton" aria-hidden="true" />
    <span className="cs-skeleton" aria-hidden="true" />
  </div>
  if (state.error) return <div><Failure message={state.error} /><button onClick={state.reload}>Réessayer</button></div>
  return children(state.data)
}
export function Empty({ children = 'Aucun résultat.' }) {
  return <p className="cs-muted">{children}</p>
}
export function Card({ children, className = '' }) {
  return <article className={'cs-card ' + className}>{children}</article>
}
export function StatusBadge({ status }) {
  return <span className="cs-status" data-status={status}>{label(status)}</span>
}
export function DataTable({ title, columns, children }) {
  return <div className="cs-table-wrap">
    <table className="cs-table">
      <caption className="cs-visually-hidden">{title}</caption>
      <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
}
export function OfferSummary({ offer, onOpen }) {
  const state = offerState(offer)
  const image = offer.imageURL && /^https?:\/\//i.test(offer.imageURL) ? offer.imageURL : null
  const surprise = offer.offerType === 'surprise_basket'
  return <Card className="cs-product">
    <div className="cs-product-media">
      {image ? <img className="cs-offer-image" src={image} alt="" loading="lazy" /> :
        <div className="cs-product-no-photo" aria-label="Photo indisponible" role="img"><Icon name={surprise ? 'surprise' : 'meal'} size={42} /></div>}
      {surprise && <span className="cs-badge"><Icon name="surprise" size={15} /> Panier surprise</span>}
    </div>
    <div className="cs-product-body">
      <h3>{offer.name}</h3>
      <p className="cs-product-shop"><Icon name="shop" size={16} /> {offer.shopName ?? offer.category}</p>
      <div className="cs-product-prices"><strong>{money(offer.discountPrice)}</strong> <del>{money(offer.originalPrice)}</del></div>
      {state === 'available' && <p className="cs-product-stock">{offer.availableQuantity ?? offer.quantity ?? 0} portion(s) en stock · Disponible</p>}
      {state === 'disabled' && <span className="cs-badge">Désactivée par l’administration</span>}
      {state !== 'available' && state !== 'disabled' && <p className="cs-product-stock">{label(state)}</p>}
      {onOpen && <button aria-label={'Voir l’offre ' + offer.name} onClick={onOpen}>Voir l’offre <Icon name="arrow" size={17} /></button>}
    </div>
  </Card>
}
export function Dialog({ title, onClose, children, editorial = false }) {
  const dialog = useRef(null)
  useEffect(() => { dialog.current.showModal() }, [])
  const heading = <header><h2>{title}</h2><button type="button" aria-label="Fermer" onClick={onClose}><Icon name="close" /></button></header>
  return <dialog ref={dialog} className={'cs-dialog' + (editorial ? ' cs-dialog-editorial' : '')} aria-label={title} onCancel={event => { event.preventDefault(); onClose() }}>
    {editorial ? <div className="cs-auth-split">
      <div className="cs-auth-content">{heading}{children}</div>
      <img className="cs-auth-photo" src={import.meta.env.BASE_URL + 'assets/editorial/campus.webp'} alt="" />
    </div> : <>{heading}{children}</>}
  </dialog>
}
export function Confirm({ title, children, onClose, onConfirm, submitLabel = 'Confirmer' }) {
  const action = useAction()
  return <Dialog title={title} onClose={() => { if (!action.pending) onClose() }}>
    {children}
    <Failure message={action.error} />
    <div className="cs-actions">
      <button type="button" onClick={onClose} disabled={action.pending}>Annuler</button>
      <button type="button" className="cs-primary" disabled={action.pending}
        onClick={() => action.run(async () => { await onConfirm(); onClose() })}>
        {action.pending ? 'En cours…' : submitLabel}
      </button>
    </div>
  </Dialog>
}
export function ReservationSummary({ reservation: item }) {
  return <>
    <h3>{item.offerName ?? item.offer?.name ?? 'Réservation'}</h3>
    <p>{item.quantity} portion(s) · {money(item.totalPrice)}</p>
    <p>{label(item.status)} · Paiement : {label(item.paymentStatus)}</p>
    {(item.pickupStart || item.pickupEnd) && <p>Retrait : {date(item.pickupStart)} – {date(item.pickupEnd)}</p>}
    {item.shopName && <p>{item.shopName}</p>}
    <small>Référence : {keyOf(item)}</small>
  </>
}
