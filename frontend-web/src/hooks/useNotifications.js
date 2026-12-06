import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../services/api'

const REFRESH_MS = 60_000

// Loads the signed-in user's notifications, refreshes them every minute
// and when the tab becomes visible again.
export function useNotifications(enabled) {
  const [items, setItems] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)
  const [checkedAt, setCheckedAt] = useState(0)
  const active = useRef(true)

  const reload = useCallback(async () => {
    if (!enabled) return
    try {
      const response = await api.notifications()
      if (!active.current) return
      // Newest first (the backend already sorts; kept safe here).
      const list = Array.isArray(response?.data) ? [...response.data] : []
      list.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
      setItems(list)
      setError(null)
    } catch (failure) {
      if (active.current) setError(errorMessage(failure))
    } finally {
      if (active.current) {
        setLoaded(true)
        setCheckedAt(Date.now())
      }
    }
  }, [enabled])

  useEffect(() => {
    active.current = true
    if (!enabled) return () => { active.current = false }
    queueMicrotask(() => { void reload() })
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void reload() }, REFRESH_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') void reload() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, reload])

  async function markRead(key) {
    await api.readNotification(key)
    setItems(current => current.map(item => item.id === key ? { ...item, read: true } : item))
  }

  // No "mark all" endpoint in the backend: the existing route is called for
  // each unread notification, one after the other.
  async function markAllRead() {
    for (const item of items.filter(entry => !entry.read)) await markRead(item.id)
  }

  // checkedAt: time of the last load, used to tell recent notifications.
  return { items, loaded, error, reload, markRead, markAllRead, checkedAt, unread: items.filter(item => !item.read).length }
}
