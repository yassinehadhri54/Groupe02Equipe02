import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import marker from 'leaflet/dist/images/marker-icon.png'
import 'leaflet/dist/leaflet.css'
import { api } from '../services/api'
import { useResource } from '../hooks/useResource'
import { Card, Empty, Resource } from '../components/shared'
import Icon from '../components/Icon'
import { date, keyOf, label, money, offerState } from '../components/format'
import { discountPercent, distanceOf, filterShops, formatDistance, hasPosition, isBookable, isWebImage, normalize } from './radarFilters'
import { OfferDetail } from './Student'

// Default search point (centre of Tunis, as before). The user's own position is
// only kept in memory (React state) and never saved.
const tunis = [36.8065, 10.1815]
const initialZoom = 13
const radiusChoices = [1, 3, 5, 10, 20]
const pin = L.icon({ iconUrl: marker, iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [0, -35] })

function MapTools({ center, onCenter }) {
  const map = useMap()
  return <div className="cs-map-tools">
    <button type="button" onClick={() => map.setView(center, initialZoom)}>Retour à la vue initiale</button>
    <button type="button" onClick={() => {
      const point = map.getCenter()
      onCenter([point.lat, point.lng])
    }}>Rechercher au centre de la carte</button>
  </div>
}

function ShopPopup({ shop, image, onOpen }) {
  const count = shop.offersCount ?? 0
  return <div className="cs-radar-popup">
    {image ? <img src={image} alt="" loading="lazy" /> : <Icon name="shop" size={28} />}
    <strong>{shop.name}</strong>
    {shop.address && <span>{shop.address}</span>}
    <span>{count} offre{count > 1 ? 's' : ''} disponible{count > 1 ? 's' : ''}</span>
    <button type="button" aria-label={`Voir les offres de ${shop.name}`} onClick={onOpen}>Voir les offres</button>
  </div>
}

function RadarMap({ center, entries, loaded, hasShops, onCenter, onOpen }) {
  const placed = entries.filter(({ shop }) => hasPosition(shop))
  return <div className="cs-radar-map">
    <MapContainer className="cs-map" key={center.join(',')} center={center} zoom={initialZoom} scrollWheelZoom={false} zoomControl>
      <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' />
      <MapTools center={center} onCenter={onCenter} />
      {placed.map(({ shop, offers }) =>
        <Marker key={keyOf(shop)} position={[shop.latitude, shop.longitude]} icon={pin} alt={shop.name} title={shop.name}>
          <Popup><ShopPopup shop={shop} image={offers.find(offer => isWebImage(offer.imageURL))?.imageURL}
            onOpen={() => onOpen(keyOf(shop))} /></Popup>
        </Marker>)}
    </MapContainer>
    {loaded && !placed.length && <p className="cs-map-empty" role="status">
      {hasShops ? 'Aucun commerce ne correspond à vos filtres sur la carte.' : 'Aucun commerce à afficher sur la carte.'}</p>}
  </div>
}

function ShopList({ state, entries, selected, onOpen }) {
  return <Resource state={state}>{({ data: shops = [] }) => !shops.length ? <>
    <Empty>Aucun commerce approuvé dans ce rayon.</Empty>
    <p className="cs-muted">Essayez un rayon plus grand ou déplacez la carte.</p>
  </> : !entries.length ? <Empty>Aucun commerce ne correspond à votre recherche.</Empty> :
    <ul className="cs-radar-shops">{entries.map(({ shop, matched }) => {
      const km = distanceOf(shop)
      const count = shop.offersCount ?? 0
      return <li key={keyOf(shop)}><Card className={selected === keyOf(shop) ? 'is-selected' : ''}>
        <h3>{shop.name}</h3>
        {shop.address && <p>{shop.address}</p>}
        <p className="cs-radar-meta">
          {km !== null && <span>{formatDistance(km)}</span>}
          <span>{count} offre{count > 1 ? 's' : ''} disponible{count > 1 ? 's' : ''}</span>
        </p>
        {matched.length > 0 && <p className="cs-muted">Correspond : {matched.map(offer => offer.name).join(', ')}</p>}
        <button type="button" aria-label={`Voir les offres de ${shop.name}`}
          aria-pressed={selected === keyOf(shop)} onClick={() => onOpen(keyOf(shop))}>Voir les offres</button>
      </Card></li>
    })}</ul>}</Resource>
}

function RadarOffer({ offer, onReserve }) {
  const state = offerState(offer)
  const bookable = isBookable(offer)
  const percent = discountPercent(offer)
  const quantity = Number(offer.availableQuantity)
  return <Card className={bookable ? '' : 'is-unavailable'}>
    {isWebImage(offer.imageURL) && <img className="cs-offer-image" src={offer.imageURL} alt="" loading="lazy" />}
    <h4>{offer.name}</h4>
    <p className="cs-radar-meta">
      {percent !== null && <span className="cs-badge">-{percent} %</span>}
      {offer.offerType === 'surprise_basket' && <span className="cs-badge">Panier surprise</span>}
      {offer.category && <span>{offer.category}</span>}
    </p>
    <p><strong>{money(offer.discountPrice)}</strong> <del>{money(offer.originalPrice)}</del></p>
    <p>Quantité : {Number.isFinite(quantity) && quantity > 0 ? `${quantity} portion${quantity > 1 ? 's' : ''}` : 'aucune'}</p>
    <p>Retrait : {date(offer.pickupStart)} – {date(offer.pickupEnd)}</p>
    <button type="button" className={bookable ? 'cs-primary' : ''} disabled={!bookable}
      aria-label={bookable ? `Réserver ${offer.name}` : `${offer.name} : ${state === 'available' ? 'Épuisée' : label(state)}`}
      onClick={() => onReserve(keyOf(offer))}>
      {bookable ? 'Réserver' : state === 'available' ? 'Épuisée' : label(state)}
    </button>
  </Card>
}

function ShopOffers({ shop, category, onReserve, onClose }) {
  const shopId = keyOf(shop)
  const load = useCallback(() => api.catalog({ shopId }), [shopId])
  const state = useResource(load)
  const panel = useRef(null)
  useEffect(() => { panel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }) }, [shopId])
  return <section className="cs-radar-offers" ref={panel} aria-labelledby="radar-offers-title">
    <div className="cs-page-head">
      <div><h3 id="radar-offers-title">Offres de {shop.name}</h3>
        {category && <p className="cs-muted">Catégorie : {category}</p>}</div>
      <button type="button" onClick={onClose}>Fermer</button>
    </div>
    <Resource state={state}>{({ data = [] }) => {
      const offers = data.filter(offer => offer.shopId === undefined || offer.shopId === shopId)
        .filter(offer => !category || normalize(offer.category) === normalize(category))
        .sort((a, b) => isBookable(b) - isBookable(a))
      return offers.length ? <div className="cs-grid">{offers.map(offer =>
        <RadarOffer key={keyOf(offer)} offer={offer} onReserve={onReserve} />)}</div>
        : <Empty>Aucune offre disponible pour ce commerce en ce moment.</Empty>
    }}</Resource>
  </section>
}

function useLocate(onFound) {
  const [geo, setGeo] = useState({ status: 'idle' })
  function locate() {
    // Asked only on click, and never again after a refusal: the browser would
    // either prompt again or fail silently.
    if (geo.status === 'pending' || geo.status === 'denied') return
    if (!navigator.geolocation) {
      setGeo({ status: 'unsupported', message: 'La localisation n’est pas disponible sur cet appareil. Déplacez la carte ou choisissez un rayon.' })
      return
    }
    setGeo({ status: 'pending' })
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      onFound([coords.latitude, coords.longitude])
      setGeo({ status: 'done', message: 'Carte centrée sur votre position (elle n’est pas enregistrée).' })
    }, error => setGeo(error?.code === 1
      ? { status: 'denied', message: 'Position refusée : pas de souci ! Déplacez la carte ou saisissez des coordonnées. Pour utiliser votre position plus tard, autorisez-la dans les réglages du navigateur.' }
      : { status: 'error', message: 'Position refusée ou indisponible pour le moment. Déplacez la carte ou réessayez plus tard.' }),
    { timeout: 10000, maximumAge: 60000, enableHighAccuracy: false })
  }
  return [geo, locate]
}

function RadarPage({ user, login, onReserved }) {
  const [center, setCenter] = useState(tunis)
  const [radius, setRadius] = useState(3)
  const [filters, setFilters] = useState({ q: '', availability: 'all', category: '', sort: 'distance' })
  const [selected, setSelected] = useState(null)
  const [detail, setDetail] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [geo, locate] = useLocate(setCenter)

  const loadShops = useCallback(() => api.nearby({ lat: center[0], lng: center[1], radius }), [center, radius])
  const shopsState = useResource(loadShops)
  // All bookable offers: search by offer, categories and popup images.
  const loadOffers = useCallback(() => api.catalog({}), [])
  const offersState = useResource(loadOffers)

  const shops = useMemo(() => shopsState.data?.data ?? [], [shopsState.data])
  const offers = useMemo(() => offersState.data?.data ?? [], [offersState.data])
  const entries = useMemo(() => filterShops(shops, offers, filters), [shops, offers, filters])
  const categories = useMemo(() => {
    const ids = new Set(shops.map(keyOf))
    return [...new Set(offers.filter(offer => ids.has(offer.shopId)).map(offer => offer.category).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'fr'))
  }, [shops, offers])
  const selectedShop = shops.find(shop => keyOf(shop) === selected) ?? null
  const set = key => event => setFilters(current => ({ ...current, [key]: event.target.value }))

  return <section className="cs-radar">
    <div className="cs-page-head">
      <div>
        <h2>Campus Radar</h2>
        <p className="cs-muted">Découvrez les commerces et les offres disponibles autour de votre campus.</p>
      </div>
      <div className="cs-actions">
        <button type="button" onClick={locate} disabled={geo.status === 'pending' || geo.status === 'denied'}
          aria-busy={geo.status === 'pending' || undefined}>
          {geo.status === 'pending' ? 'Localisation…' : 'Me localiser'}</button>
        <label>Rayon<select value={radius} onChange={event => setRadius(Number(event.target.value))}>
          {radiusChoices.map(km => <option key={km} value={km}>{km} km</option>)}
        </select></label>
      </div>
    </div>
    {geo.message && <p className={geo.status === 'done' ? 'cs-success' : 'cs-radar-note'} role="status">{geo.message}</p>}

    <form className="cs-filters" role="search" onSubmit={event => event.preventDefault()}>
      <label>Rechercher<input type="search" value={filters.q} onChange={set('q')} placeholder="Commerce ou offre" /></label>
      <label>Disponibilité<select value={filters.availability} onChange={set('availability')}>
        <option value="all">Tous les commerces</option><option value="available">Avec offres disponibles</option>
      </select></label>
      <label>Catégorie<select value={filters.category} onChange={set('category')} disabled={!categories.length}>
        <option value="">Toutes</option>{categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select></label>
      <label>Trier par<select value={filters.sort} onChange={set('sort')}>
        <option value="distance">Distance</option><option value="name">Nom</option><option value="offers">Nombre d’offres</option>
      </select></label>
    </form>
    {offersState.error && <p className="cs-muted" role="status">La recherche par offre est momentanément indisponible.{' '}
      <button type="button" className="cs-link-btn" onClick={offersState.reload}>Réessayer</button></p>}

    <div className="cs-radar-layout">
      <RadarMap center={center} entries={entries} loaded={Boolean(shopsState.data)} hasShops={shops.length > 0}
        onCenter={setCenter} onOpen={setSelected} />
      <div className="cs-radar-list">
        <h3>Commerces proches{shopsState.data ? ` (${entries.length})` : ''}</h3>
        <ShopList state={shopsState} entries={entries} selected={selected} onOpen={setSelected} />
      </div>
    </div>

    {/* A new key after a reservation reloads the quantities. */}
    {selectedShop && <ShopOffers key={keyOf(selectedShop) + ':' + reloadKey} shop={selectedShop} category={filters.category}
      onReserve={setDetail} onClose={() => setSelected(null)} />}

    <details className="cs-radar-manual">
      <summary>Saisir des coordonnées</summary>
      <form className="cs-filters" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        setCenter([Number(fields.get('lat')), Number(fields.get('lng'))])
      }}>
        <label>Latitude<input name="lat" type="number" step="any" min="-90" max="90" defaultValue={tunis[0]} required /></label>
        <label>Longitude<input name="lng" type="number" step="any" min="-180" max="180" defaultValue={tunis[1]} required /></label>
        <button>Rechercher ces coordonnées</button>
      </form>
    </details>

    {detail && <OfferDetail id={detail} user={user} login={login} close={() => setDetail(null)}
      onReserved={item => {
        setReloadKey(value => value + 1)
        shopsState.reload()
        offersState.reload()
        onReserved?.(item)
      }} />}
  </section>
}

// Campus Radar is for signed-in students only.
export default function Radar({ user, login, onReserved }) {
  if (user?.role !== 'student') return <section className="cs-radar">
    <h2>Campus Radar</h2>
    <p className="cs-muted">Campus Radar est réservé aux étudiants connectés.</p>
    {!user && login && <button className="cs-primary" onClick={login}>Se connecter</button>}
  </section>
  return <RadarPage user={user} login={login} onReserved={onReserved} />
}
