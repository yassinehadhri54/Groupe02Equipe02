import { useEffect, useId, useRef, useState } from 'react'
import { errorMessage } from '../services/api'
import { Failure } from './shared'
import { label } from './format'
import { Spinner } from './fields'

const RECENT_MS = 7 * 24 * 3600 * 1000

export function CountBadge({ count }) {
  if (!count) return null
  return <span className="cs-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>
}

export function NotificationBell({ count, onOpen, ...button }) {
  const text = count ? `Notifications, ${count} non lue${count > 1 ? 's' : ''}` : 'Notifications'
  return <button type="button" className="cs-bell" aria-label={text} title={text} onClick={onOpen} {...button}>
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" />
    </svg>
    <CountBadge count={count} />
  </button>
}

const when = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })

// Only the types the backend really emits (notificationService callers).
const kinds = {
  reservation_created: ['🛒', 'Nouvelle réservation'],
  reservation_confirmed: ['✅', 'Réservation confirmée'],
  reservation_rejected: ['⛔', 'Réservation refusée'],
  reservation_cancelled: ['🚫', 'Réservation annulée'],
  reservation_completed: ['📦', 'Retrait confirmé'],
  reservation_paid: ['💰', 'Réservation payée'],
  payment_confirmed: ['💳', 'Paiement confirmé'],
  new_user: ['👤', 'Nouveau compte'],
}

export function NotificationIcon({ type }) {
  const [icon, text] = kinds[type] ?? ['🔔', 'Notification']
  return <span className="cs-notif-icon" role="img" aria-label={text} title={text}>{icon}</span>
}

const unreadText = count => count
  ? `${count} non lue${count > 1 ? 's' : ''}`
  : 'Tout est lu'

// Bell of the header + drop-down panel. Uses the single useNotifications
// state of the app (one polling loop, nothing more).
export function NotificationCenter({ state, onSelect, onSeeAll }) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(null)
  const [error, setError] = useState(null)
  const root = useRef(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    const onKey = event => { if (event.key === 'Escape') setOpen(false) }
    const onPointer = event => { if (!root.current?.contains(event.target)) setOpen(false) }
    const onPage = () => setOpen(false)
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    window.addEventListener('hashchange', onPage)
    return () => {
      window.removeEventListener('hashchange', onPage)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [open])

  function toggle() {
    setError(null)
    // Fresh list when the panel opens.
    if (!open) void state.reload()
    setOpen(!open)
  }

  async function run(key, task) {
    if (pending) return false
    setPending(key)
    setError(null)
    try { await task(); return true } catch (failure) { setError(errorMessage(failure, true)); return false } finally { setPending(null) }
  }

  async function select(item) {
    // Marked as read by the backend first, then the related page is opened.
    const ok = await run(item.id, async () => { if (!item.read) await state.markRead(item.id) })
    if (!ok) return
    setOpen(false)
    onSelect(item)
  }

  return <div className="cs-notif-center" ref={root}>
    <NotificationBell count={state.unread} onOpen={toggle} aria-expanded={open} aria-controls={panelId} aria-haspopup="true" />
    {open && <div id={panelId} className="cs-notif-panel" role="region" aria-label="Centre de notifications">
      <div className="cs-notif-head">
        <div>
          <h2>Notifications</h2>
          <p className="cs-muted">{unreadText(state.unread)}</p>
        </div>
        {state.unread > 0 && <button type="button" className="cs-link-btn" disabled={Boolean(pending)}
          onClick={() => void run('all', state.markAllRead)}>
          {pending === 'all' && <Spinner />}Tout marquer comme lu
        </button>}
      </div>
      <Failure message={error} />
      {!state.loaded ? <p className="cs-notif-state" role="status"><Spinner />Chargement des notifications…</p>
        : state.error && state.items.length === 0 ? <div className="cs-notif-state">
          <Failure message={state.error} />
          <button type="button" onClick={() => void state.reload()}>Réessayer</button>
        </div>
          : state.items.length === 0 ? <div className="cs-notif-state">
            <span aria-hidden="true">🔔</span>
            <p><strong>Aucune notification</strong></p>
            <p className="cs-muted">Vous serez prévenu ici de l’activité de votre compte.</p>
          </div>
            : <ul className="cs-notif-items">
              {state.items.map(item => {
                const created = item.createdAt ? new Date(item.createdAt) : null
                return <li key={item.id}>
                  <button type="button" className={'cs-notif-item' + (item.read ? ' is-read' : '')}
                    disabled={Boolean(pending)} onClick={() => void select(item)}>
                    <NotificationIcon type={item.type} />
                    <span className="cs-notif-text">
                      <span className="cs-notif-title">{item.title}</span>
                      {item.body && <span className="cs-notif-body">{item.body}</span>}
                      {created && <time className="cs-muted" dateTime={item.createdAt}>{when.format(created)}</time>}
                    </span>
                    <span className={'cs-notif-status' + (item.read ? '' : ' is-unread')}>
                      {pending === item.id ? <Spinner /> : item.read ? 'Lue' : 'Non lue'}
                    </span>
                  </button>
                </li>
              })}
            </ul>}
      {state.loaded && state.error && state.items.length > 0 && <Failure message={state.error} />}
      <div className="cs-notif-foot">
        <button type="button" className="cs-link-btn" onClick={() => { setOpen(false); onSeeAll() }}>Voir toutes les notifications</button>
      </div>
    </div>}
  </div>
}

export function NotificationsPage({ state, emptyText = 'Les nouvelles notifications apparaîtront ici.' }) {
  const [pending, setPending] = useState(null)
  const [error, setError] = useState(null)
  const unreadItems = state.items.filter(item => !item.read)

  async function run(key, task) {
    if (pending) return
    setPending(key)
    setError(null)
    try { await task() } catch (failure) { setError(errorMessage(failure, true)) } finally { setPending(null) }
  }

  return <section className="cs-notifications">
    <div className="cs-page-head">
      <div>
        <h2>Notifications</h2>
        <p className="cs-muted">{state.unread
          ? `${state.unread} notification${state.unread > 1 ? 's' : ''} non lue${state.unread > 1 ? 's' : ''}`
          : 'Vous êtes à jour.'}</p>
      </div>
      <div className="cs-actions">
        <button type="button" onClick={() => run('reload', state.reload)} disabled={Boolean(pending)}>Actualiser</button>
        {unreadItems.length > 0 && <button type="button" disabled={Boolean(pending)}
          onClick={() => run('all', state.markAllRead)}>
          {pending === 'all' && <Spinner />}Tout marquer comme lu
        </button>}
      </div>
    </div>
    <Failure message={error || state.error} />
    {!state.loaded ? <ul className="cs-notification-list" aria-busy="true">
      {[0, 1, 2].map(key => <li key={key} className="cs-skeleton" />)}
    </ul> : state.items.length === 0 ? <div className="cs-empty-state">
      <span aria-hidden="true">🔔</span>
      <h3>Aucune notification</h3>
      <p className="cs-muted">{emptyText}</p>
    </div> : <ul className="cs-notification-list">
      {state.items.map(item => {
        const created = item.createdAt ? new Date(item.createdAt) : null
        const recent = !item.read && created && state.checkedAt - created.getTime() < RECENT_MS
        const details = item.type === 'new_user'
          ? [item.data?.fullName, item.data?.role && label(item.data.role), item.data?.status && label(item.data.status)].filter(Boolean)
          : []
        return <li key={item.id} className={'cs-notification' + (item.read ? ' is-read' : '')}>
          <NotificationIcon type={item.type} />
          <div className="cs-notification-body">
            <p className="cs-notification-title">
              {item.title}
              {recent && <span className="cs-new">NEW</span>}
              {!item.read && <span className="cs-visually-hidden"> (non lue)</span>}
            </p>
            <p>{item.body}</p>
            {details.length > 0 && <p className="cs-notification-meta">{details.join(' · ')}</p>}
            {created && <time className="cs-muted" dateTime={item.createdAt}>{when.format(created)}</time>}
          </div>
          {!item.read && <button type="button" disabled={Boolean(pending)}
            onClick={() => run(item.id, () => state.markRead(item.id))}>
            {pending === item.id && <Spinner />}Marquer comme lu
          </button>}
        </li>
      })}
    </ul>}
  </section>
}
