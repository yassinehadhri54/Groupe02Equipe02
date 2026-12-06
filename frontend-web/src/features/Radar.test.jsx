import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Radar from './Radar'
import { api } from '../services/api'
import { discountPercent, distanceOf, filterShops, formatDistance, isBookable } from './radarFilters'

vi.mock('../services/api', async importOriginal => {
  const module = await importOriginal()
  return { ...module, api: Object.fromEntries(Object.keys(module.api).map(name => [name, vi.fn()])) }
})
const map = vi.hoisted(() => ({ setView: () => {}, getCenter: () => ({ lat: 36.9, lng: 10.3 }) }))
// Markers and popups are rendered inline so their content can be checked.
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  Marker: ({ children, title }) => <div data-testid="marker" aria-label={title}>{children}</div>,
  Popup: ({ children }) => <div data-testid="popup">{children}</div>,
  useMap: () => map,
}))

const student = { uid: 'student', role: 'student', status: 'active', fullName: 'Étudiant QA' }
const cantine = { shopId: 'cantine', name: 'Cantine Centrale', address: 'Rue du Campus', latitude: 36.81, longitude: 10.18,
  distanceKm: 0.45, distanceMeters: 450, offersCount: 2 }
const boulangerie = { shopId: 'boulangerie', name: 'Boulangerie Nord', address: 'Avenue Nord', latitude: 36.82, longitude: 10.19,
  distanceKm: 2.3, distanceMeters: 2300, offersCount: 1 }
const noPosition = { shopId: 'kiosque', name: 'Kiosque Sans Position', address: '', distanceKm: null, offersCount: 0 }
const future = '2099-01-01T12:00'
const sandwich = { id: 'sandwich', shopId: 'cantine', name: 'Sandwich thon', category: 'Sandwichs', status: 'available',
  discountPrice: 3, originalPrice: 6, availableQuantity: 4, pickupStart: '2099-01-01T10:00', pickupEnd: future,
  imageURL: 'https://images.example.test/sandwich.jpg' }
const soldOut = { id: 'soldout', shopId: 'cantine', name: 'Couscous du jour', category: 'Repas', status: 'available',
  discountPrice: 4, originalPrice: 10, availableQuantity: 0, pickupStart: '2099-01-01T10:00', pickupEnd: future }
const expired = { id: 'expired', shopId: 'cantine', name: 'Salade de midi', category: 'Repas', status: 'available',
  discountPrice: 2, originalPrice: 5, availableQuantity: 3, pickupStart: '2020-01-01T10:00', pickupEnd: '2020-01-01T12:00' }
const croissant = { id: 'croissant', shopId: 'boulangerie', name: 'Croissants', category: 'Viennoiseries', status: 'available',
  discountPrice: 1, originalPrice: 2, availableQuantity: 6, pickupStart: '2099-01-01T07:00', pickupEnd: future }

function stubGeolocation(getCurrentPosition) {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } })
}
function renderRadar(props = {}) {
  const user = userEvent.setup()
  const onReserved = vi.fn()
  render(<Radar user={student} login={vi.fn()} onReserved={onReserved} {...props} />)
  return { user, onReserved }
}
const shopCards = () => screen.getAllByRole('listitem').map(item => within(item).getByRole('heading').textContent)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  map.setView = vi.fn()
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  api.nearby.mockResolvedValue({ data: [cantine, boulangerie, noPosition] })
  api.catalog.mockImplementation(async filters => ({
    data: filters?.shopId === 'cantine' ? [sandwich, soldOut, expired]
      : filters?.shopId ? [croissant] : [sandwich, croissant],
  }))
})
afterEach(() => {
  cleanup()
  delete navigator.geolocation
})

describe('Campus Radar', () => {
  it('est réservé aux étudiants connectés', () => {
    const login = vi.fn()
    render(<Radar user={null} login={login} />)
    expect(screen.getByText('Campus Radar est réservé aux étudiants connectés.')).toBeVisible()
    expect(api.nearby).not.toHaveBeenCalled()
    cleanup()
    render(<Radar user={{ ...student, role: 'merchant' }} login={login} />)
    expect(screen.getByText('Campus Radar est réservé aux étudiants connectés.')).toBeVisible()
    expect(api.nearby).not.toHaveBeenCalled()
  })

  it('affiche le titre, les marqueurs réels et des popups complets', async () => {
    renderRadar()
    expect(screen.getByRole('heading', { name: 'Campus Radar' })).toBeVisible()
    expect(screen.getByText('Découvrez les commerces et les offres disponibles autour de votre campus.')).toBeVisible()
    expect(await screen.findAllByTestId('marker')).toHaveLength(2)
    expect(api.nearby).toHaveBeenCalledWith({ lat: 36.8065, lng: 10.1815, radius: 3 })
    const popup = (await screen.findAllByTestId('popup'))[0]
    expect(within(popup).getByText('Cantine Centrale')).toBeVisible()
    expect(within(popup).getByText('Rue du Campus')).toBeVisible()
    expect(within(popup).getByText('2 offres disponibles')).toBeVisible()
    await waitFor(() => expect(popup.querySelector('img')).toHaveAttribute('src', sandwich.imageURL))
    expect(within(popup).getByRole('button', { name: 'Voir les offres de Cantine Centrale' })).toHaveTextContent('Voir les offres')
    // Distance only when the server sent a valid one.
    expect(screen.getByText('450 m')).toBeVisible()
    expect(screen.getByText('2,3 km')).toBeVisible()
    const kiosque = screen.getAllByRole('listitem')[2]
    expect(within(kiosque).queryByText(/\d\s?(m|km)$/)).toBeNull()
  })

  it('montre un état vide sans commerce et sur la carte', async () => {
    api.nearby.mockResolvedValue({ data: [] })
    renderRadar()
    expect(await screen.findByText('Aucun commerce approuvé dans ce rayon.')).toBeVisible()
    expect(screen.getByText('Aucun commerce à afficher sur la carte.')).toBeVisible()
    expect(screen.queryAllByTestId('marker')).toHaveLength(0)
  })

  it('recherche par commerce et par offre, filtre et trie', async () => {
    const { user } = renderRadar()
    await screen.findAllByTestId('marker')
    expect(shopCards()).toEqual(['Cantine Centrale', 'Boulangerie Nord', 'Kiosque Sans Position'])
    await user.type(screen.getByLabelText('Rechercher'), 'croissant')
    expect(shopCards()).toEqual(['Boulangerie Nord'])
    expect(screen.getByText('Correspond : Croissants')).toBeVisible()
    expect(screen.getAllByTestId('marker')).toHaveLength(1)
    await user.clear(screen.getByLabelText('Rechercher'))
    await user.type(screen.getByLabelText('Rechercher'), 'cantine')
    expect(shopCards()).toEqual(['Cantine Centrale'])
    await user.clear(screen.getByLabelText('Rechercher'))
    await user.selectOptions(screen.getByLabelText('Catégorie'), 'Sandwichs')
    expect(shopCards()).toEqual(['Cantine Centrale'])
    await user.selectOptions(screen.getByLabelText('Catégorie'), '')
    await user.selectOptions(screen.getByLabelText('Disponibilité'), 'available')
    expect(shopCards()).toEqual(['Cantine Centrale', 'Boulangerie Nord'])
    await user.selectOptions(screen.getByLabelText('Trier par'), 'name')
    expect(shopCards()).toEqual(['Boulangerie Nord', 'Cantine Centrale'])
    await user.type(screen.getByLabelText('Rechercher'), 'introuvable')
    expect(screen.getByText('Aucun commerce ne correspond à votre recherche.')).toBeVisible()
    expect(screen.getByText('Aucun commerce ne correspond à vos filtres sur la carte.')).toBeVisible()
  })

  it('liste les offres d’un commerce et bloque les offres épuisées ou expirées', async () => {
    api.offer.mockResolvedValue({ data: sandwich })
    api.reserve.mockResolvedValue({ data: { reservationId: 'r1', quantity: 1, totalPrice: 3, status: 'pending', paymentStatus: 'unpaid' } })
    const { user, onReserved } = renderRadar()
    const [fromPopup] = await screen.findAllByRole('button', { name: 'Voir les offres de Cantine Centrale' })
    await user.click(fromPopup)
    await waitFor(() => expect(api.catalog).toHaveBeenLastCalledWith({ shopId: 'cantine' }))
    const panel = await screen.findByRole('region', { name: 'Offres de Cantine Centrale' })
    expect(await within(panel).findByText('-50 %')).toBeVisible()
    expect(within(panel).getByText('Quantité : 4 portions')).toBeVisible()
    expect(within(panel).getAllByText(/^Retrait :/)).toHaveLength(3)
    expect(within(panel).getByRole('button', { name: 'Couscous du jour : Épuisée' })).toBeDisabled()
    expect(within(panel).getByRole('button', { name: 'Salade de midi : Expirée' })).toBeDisabled()
    await user.click(within(panel).getByRole('button', { name: 'Réserver Sandwich thon' }))
    const dialog = await screen.findByRole('dialog', { name: 'Détail de l\'offre' })
    const confirm = await within(dialog).findByRole('button', { name: 'Confirmer la réservation' })
    await user.dblClick(confirm)
    expect(await within(dialog).findByText('Réservation créée.')).toBeVisible()
    expect(api.reserve).toHaveBeenCalledExactlyOnceWith({ offerId: 'sandwich', quantity: 1 })
    expect(onReserved).toHaveBeenCalledOnce()
  })

  it('localise sur demande sans enregistrer la position', async () => {
    const getCurrentPosition = vi.fn(success => success({ coords: { latitude: 36.85, longitude: 10.2 } }))
    stubGeolocation(getCurrentPosition)
    const { user } = renderRadar()
    await screen.findAllByTestId('marker')
    expect(getCurrentPosition).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Me localiser' }))
    await waitFor(() => expect(api.nearby).toHaveBeenLastCalledWith({ lat: 36.85, lng: 10.2, radius: 3 }))
    expect(screen.getByText(/Carte centrée sur votre position/)).toBeVisible()
    expect(JSON.stringify({ ...localStorage })).not.toContain('36.85')
  })

  it('reste aimable après un refus et ne redemande pas la permission', async () => {
    const getCurrentPosition = vi.fn((_, onError) => onError({ code: 1 }))
    stubGeolocation(getCurrentPosition)
    const { user } = renderRadar()
    await screen.findAllByTestId('marker')
    const locate = screen.getByRole('button', { name: 'Me localiser' })
    await user.click(locate)
    expect(await screen.findByText(/Position refusée : pas de souci/)).toBeVisible()
    expect(locate).toBeDisabled()
    await user.click(locate)
    expect(getCurrentPosition).toHaveBeenCalledOnce()
    expect(screen.getAllByTestId('marker')).toHaveLength(2)
  })

  it('revient à la vue initiale et change de rayon', async () => {
    const { user } = renderRadar()
    await screen.findAllByTestId('marker')
    await user.click(screen.getByRole('button', { name: 'Retour à la vue initiale' }))
    expect(map.setView).toHaveBeenCalledWith([36.8065, 10.1815], 13)
    await user.selectOptions(screen.getByLabelText('Rayon'), '10')
    await waitFor(() => expect(api.nearby).toHaveBeenLastCalledWith({ lat: 36.8065, lng: 10.1815, radius: 10 }))
  })
})

describe('Outils Campus Radar', () => {
  it('calcule distance, réduction et disponibilité', () => {
    expect(distanceOf({ distanceKm: 1.25 })).toBe(1.25)
    expect(distanceOf({ distanceMeters: 800 })).toBe(0.8)
    expect(distanceOf({ distanceKm: null, distanceMeters: undefined })).toBeNull()
    expect(distanceOf({ distanceKm: -1 })).toBeNull()
    expect(formatDistance(0.8)).toBe('800 m')
    expect(formatDistance(12.34)).toBe('12,3 km')
    expect(discountPercent({ originalPrice: 12, discountPrice: 5 })).toBe(58)
    expect(discountPercent({ originalPrice: 0, discountPrice: 5 })).toBeNull()
    expect(discountPercent({ originalPrice: 5, discountPrice: 6 })).toBeNull()
    expect(isBookable(sandwich)).toBe(true)
    expect(isBookable(soldOut)).toBe(false)
    expect(isBookable(expired)).toBe(false)
    expect(isBookable({ ...sandwich, adminDisabled: true })).toBe(false)
  })

  it('ignore les accents et place les distances invalides en dernier', () => {
    const shops = [noPosition, { ...cantine, name: 'Café Étoile' }, boulangerie]
    expect(filterShops(shops, [], { q: 'cafe etoile' }).map(entry => entry.shop.shopId)).toEqual(['cantine'])
    expect(filterShops(shops, [], {}).map(entry => entry.shop.shopId)).toEqual(['cantine', 'boulangerie', 'kiosque'])
  })
})
