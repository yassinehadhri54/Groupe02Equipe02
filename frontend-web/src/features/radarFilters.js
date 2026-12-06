import { keyOf, offerState } from '../components/format'

const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })

// Lower case, without accents: "Café" matches "cafe".
export const normalize = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
export const hasPosition = shop => Number.isFinite(shop.latitude) && Math.abs(shop.latitude) <= 90 &&
  Number.isFinite(shop.longitude) && Math.abs(shop.longitude) <= 180
export const isWebImage = url => typeof url === 'string' && /^https?:\/\//i.test(url)

// Distance in km, or null when the server sent nothing usable.
export function distanceOf(shop) {
  const km = Number.isFinite(shop.distanceKm) ? shop.distanceKm
    : Number.isFinite(shop.distanceMeters) ? shop.distanceMeters / 1000 : NaN
  return km >= 0 ? km : null
}
export function formatDistance(km) {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${decimal.format(km)} km`
}
export function discountPercent(offer) {
  const original = Number(offer.originalPrice)
  const price = Number(offer.discountPrice)
  if (!(original > 0) || !Number.isFinite(price) || price < 0 || price >= original) return null
  return Math.round((1 - price / original) * 100)
}
// Expired, sold out or disabled offers cannot be reserved.
export const isBookable = offer => offerState(offer) === 'available' && Number(offer.availableQuantity) > 0

const sorters = {
  distance: (a, b) => (distanceOf(a.shop) ?? Infinity) - (distanceOf(b.shop) ?? Infinity),
  name: (a, b) => String(a.shop.name).localeCompare(String(b.shop.name), 'fr'),
  offers: (a, b) => (b.shop.offersCount ?? 0) - (a.shop.offersCount ?? 0),
}

// Shops kept by the search and filters, with their offers and the offers that matched the search.
export function filterShops(shops, offers, { q = '', availability = 'all', category = '', sort = 'distance' } = {}) {
  const words = normalize(q).split(/\s+/).filter(Boolean)
  const matches = text => words.every(word => normalize(text).includes(word))
  const byShop = new Map()
  for (const offer of offers) byShop.set(offer.shopId, [...(byShop.get(offer.shopId) ?? []), offer])
  return shops.map(shop => {
    const own = byShop.get(keyOf(shop)) ?? []
    const inCategory = category ? own.filter(offer => normalize(offer.category) === normalize(category)) : own
    const matched = words.length ? inCategory.filter(offer => matches([offer.name, offer.category, offer.description].join(' '))) : []
    const keep = (!words.length || matches([shop.name, shop.address].join(' ')) || matched.length > 0) &&
      (!category || inCategory.length > 0) &&
      (availability !== 'available' || shop.offersCount > 0)
    return keep && { shop, offers: own, matched }
  }).filter(Boolean).sort(sorters[sort] ?? sorters.distance)
}
