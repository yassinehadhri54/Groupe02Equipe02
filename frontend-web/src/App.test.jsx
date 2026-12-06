import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { api, tokenKey } from './services/api'

vi.mock('./services/api', async importOriginal => {
  const module = await importOriginal()
  return { ...module, api: Object.fromEntries(Object.keys(module.api).map(name => [name, vi.fn()])) }
})
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }) => <div>{children}</div>, Marker: () => null, Popup: () => null,
  TileLayer: () => null, useMap: () => ({ getCenter: () => ({ lat: 36.8, lng: 10.2 }) }),
}))
const student = { uid: 'student', role: 'student', status: 'active', fullName: 'Étudiant QA' }
const merchant = { uid: 'merchant', role: 'merchant', status: 'active', fullName: 'Commerce QA' }
const admin = { uid: 'admin', role: 'admin', status: 'active', fullName: 'Admin QA' }
const offer = { id: 'offer', name: 'Panier QA', shopName: 'Cantine QA', description: 'Selon arrivage', category: 'Repas',
  discountPrice: 5, originalPrice: 12, availableQuantity: 2, quantity: 5, status: 'available',
  offerType: 'surprise_basket', foodInfo: 'Végétarien', allergenInfo: 'Gluten', pickupStart: '17:00', pickupEnd: '19:00' }
const booking = { reservationId: 'booking', offerId: 'offer', offerName: offer.name, quantity: 2, totalPrice: 10,
  status: 'pending', paymentStatus: 'unpaid', pickupStart: offer.pickupStart, pickupEnd: offer.pickupEnd }
const impact = { recoveredOrders: 1, portions: 2, savings: 0, missingSavings: 1,
  participatingShops: 1, weekly: [{ start: '2026-11-23', recoveredOrders: 1, portions: 2, savings: 0, missingSavings: 1 }],
  monthly: [{ start: '2026-11-01', recoveredOrders: 0, portions: 0, savings: 0, missingSavings: 0 }] }
const shop = { id: 'shop', name: 'Cantine QA', status: 'approved' }
const button = name => screen.getByRole('button', { name })
const link = name => screen.getByRole('link', { name })
async function connect(role, page) {
  localStorage.setItem(tokenKey, 'simulated-token')
  api.me.mockResolvedValue({ user: role })
  if (page) history.replaceState(null, '', '#' + page)
  const interaction = userEvent.setup()
  render(<App />)
  await screen.findByText(role.fullName + ' · ' +
    ({ student: 'Étudiant', merchant: 'Commerçant', admin: 'Administrateur' })[role.role])
  return interaction
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  api.catalog.mockResolvedValue({ data: [offer] })
  api.offer.mockResolvedValue({ data: offer })
  api.dashboard.mockResolvedValue({ data: { impact, ecoPoints: { total: 20, perItem: 10,
    history: [{ reservationId: 'booking', date: '2026-11-23', points: 20 }] } } })
  api.myShop.mockResolvedValue({ data: shop })
  api.myReservations.mockResolvedValue({ data: [booking] })
  api.merchantOffers.mockResolvedValue({ data: [offer] })
})
afterEach(() => cleanup())

describe('Parcours CampusSave simulés', () => {
  it('ignore un faux rôle admin et les liens privés sans session vérifiée', async () => {
    localStorage.setItem('campussave_user', JSON.stringify(admin))
    history.replaceState(null, '', '#users')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Panier QA' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).toBeNull()
    expect(api.users).not.toHaveBeenCalled()
  })

  it('valide la session auprès du serveur et expire une session révoquée', async () => {
    const user = userEvent.setup()
    api.login.mockResolvedValue({ user: admin, tokens: { idToken: 'simulated-token' } })
    api.me.mockResolvedValue({ user: student })
    render(<App />)
    await user.click(button('Connexion'))
    await user.type(screen.getByLabelText('E-mail'), 'student@example.test')
    await user.type(screen.getByLabelText('Mot de passe'), 'mock-password')
    await user.click(button('Se connecter'))
    expect(await screen.findByRole('link', { name: 'EcoPoints' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).toBeNull()
    window.dispatchEvent(new Event('campussave:expired'))
    expect(await screen.findByText(/session a expiré/)).toBeVisible()
  })

  it('explique un login refusé et protège la saisie des corrections du clavier mobile', async () => {
    const user = userEvent.setup()
    api.login.mockRejectedValue({ config: { url: '/api/auth/login' },
      response: { status: 401, data: { message: 'Invalid email or password.' } } })
    render(<App />)
    await user.click(button('Connexion'))
    const email = screen.getByLabelText('E-mail')
    const password = screen.getByLabelText('Mot de passe')
    for (const input of [email, password]) {
      expect(input).toHaveAttribute('autocapitalize', 'none')
      expect(input).toHaveAttribute('autocorrect', 'off')
      expect(input).toHaveAttribute('spellcheck', 'false')
    }
    await user.type(email, 'student@example.test')
    await user.type(password, 'mauvais-mdp')
    await user.click(button('Se connecter'))
    expect(await screen.findByText(/E-mail ou mot de passe incorrect/)).toBeVisible()
    expect(screen.queryByText(/session expirée/)).toBeNull()
    expect(localStorage.getItem(tokenKey)).toBeNull()
  })

  it('lit le catalogue réel, filtre les paniers et ne réserve que le stock disponible', async () => {
    const user = await connect(student)
    await user.selectOptions(screen.getByLabelText('Type'), 'surprise_basket')
    await user.click(button('Filtrer'))
    await waitFor(() => expect(api.catalog).toHaveBeenLastCalledWith({ type: 'surprise_basket', shopId: null }))
    await user.click(await screen.findByRole('button', { name: 'Voir l’offre Panier QA' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('Allergènes : Gluten')).toBeVisible()
    const quantity = within(dialog).getByRole('spinbutton', { name: 'Quantité' })
    expect(quantity).toHaveAttribute('max', '2')
    await user.clear(quantity)
    await user.type(quantity, '2')
    api.reserve.mockResolvedValue({ data: booking })
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la réservation' }))
    expect(await within(dialog).findByText('Réservation créée.')).toBeVisible()
    expect(api.reserve).toHaveBeenCalledExactlyOnceWith({ offerId: 'offer', quantity: 2 })
  })

  it('empêche les doubles soumissions et confirme uniquement un paiement Mock', async () => {
    const user = await connect(student, 'bookings')
    api.paymentConfig.mockResolvedValue({ data: { mode: 'mock' } })
    api.initiatePayment.mockResolvedValue({ data: { mode: 'mock', paymentId: 'payment' } })
    let complete
    api.confirmPayment.mockImplementation(() => new Promise(resolve => { complete = resolve }))
    await user.click(await screen.findByRole('button', { name: 'Voir la réservation' }))
    await user.click(button('Procéder au paiement'))
    await user.dblClick(await screen.findByRole('button', { name: 'Confirmer le paiement simulé' }))
    expect(api.initiatePayment).toHaveBeenCalledExactlyOnceWith('booking')
    expect(api.confirmPayment).toHaveBeenCalledExactlyOnceWith('payment')
    complete({ data: { status: 'paid' } })
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByText('Paiement effectué avec succès !')).toBeVisible()
    expect(within(dialog).getByText('Statut du paiement').nextSibling).toHaveTextContent('Payé')
    expect(within(dialog).getByRole('heading', { name: 'Mon QR Code de récupération' })).toBeVisible()
  })

  it('affiche le paiement DHMAD Sandbox sans le lancer automatiquement', async () => {
    const user = await connect(student, 'bookings')
    api.paymentConfig.mockResolvedValue({ data: { mode: 'sandbox' } })
    api.myPayments.mockResolvedValue({ data: [] })
    await user.click(await screen.findByRole('button', { name: 'Voir la réservation' }))
    await user.click(button('Procéder au paiement'))
    expect(await screen.findByRole('button', { name: 'Payer avec DHMAD Sandbox' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Confirmer le paiement simulé' })).toBeNull()
    expect(api.initiatePayment).not.toHaveBeenCalled()
  })

  it('affiche le QR de récupération d’une réservation payée, en grand et téléchargeable, sans le token en clair', async () => {
    api.myReservations.mockResolvedValue({ data: [{ ...booking, status: 'confirmed', paymentStatus: 'paid', shopName: 'Cantine QA' }] })
    api.qr.mockResolvedValue({ data: { qrCode: 'data:image/png;base64,AAAA', token: 'not-visible' } })
    const user = await connect(student, 'bookings')
    expect(await screen.findByText('Prête pour le retrait')).toBeVisible()
    await user.click(button('Mon QR Code'))
    const panel = await screen.findByRole('region', { name: 'Mon QR Code de récupération' })
    expect(await within(panel).findByRole('img', { name: /QR Code de récupération/ })).toHaveAttribute('src', 'data:image/png;base64,AAAA')
    expect(within(panel).getByText('booking')).toBeVisible()
    expect(within(panel).getByText('Panier QA')).toBeVisible()
    expect(within(panel).getByText('Cantine QA')).toBeVisible()
    expect(within(panel).getByText('En attente de retrait')).toBeVisible()
    expect(within(panel).getByRole('link', { name: 'Télécharger mon QR Code' }))
      .toHaveAttribute('download', 'campussave-qr-booking.png')
    await user.click(within(panel).getByRole('button', { name: 'Afficher mon QR Code' }))
    expect(await screen.findByRole('img', { name: /grand format/ })).toHaveAttribute('src', 'data:image/png;base64,AAAA')
    await user.click(within(panel).getByRole('button', { name: 'Voir les détails de ma réservation' }))
    expect(within(panel.closest('dialog')).getByText(/Référence : booking/)).toBeVisible()
    expect(screen.queryByText('not-visible')).toBeNull()
    expect(api.qr).toHaveBeenCalledExactlyOnceWith('booking')
  })

  it('n’affiche aucun QR tant que le paiement n’est pas confirmé', async () => {
    const user = await connect(student, 'bookings')
    await user.click(await screen.findByRole('button', { name: 'Voir la réservation' }))
    expect(screen.queryByRole('heading', { name: 'Mon QR Code de récupération' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mon QR Code' })).toBeNull()
    expect(api.qr).not.toHaveBeenCalled()
  })

  it('explique un QR refusé par le serveur (réservation d’un autre étudiant)', async () => {
    api.myReservations.mockResolvedValue({ data: [{ ...booking, status: 'confirmed', paymentStatus: 'paid' }] })
    api.qr.mockRejectedValue({ response: { status: 403, data: { message: 'You are not allowed to access this reservation.' } } })
    const user = await connect(student, 'bookings')
    await user.click(await screen.findByRole('button', { name: 'Mon QR Code' }))
    expect(await screen.findByText('Cette réservation ne vous appartient pas.')).toBeVisible()
    expect(screen.queryByRole('img', { name: /QR Code de récupération/ })).toBeNull()
  })

  it('présente les offres modérées au commerçant et conserve le format des champs en édition', async () => {
    api.merchantOffers.mockResolvedValue({ data: [{ ...offer, adminDisabled: true }] })
    api.saveOffer.mockResolvedValue({ data: offer })
    const user = await connect(merchant, 'offers')
    expect(await screen.findByText('Désactivée par l’administration')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Supprimer/ })).toBeNull()
    await user.click(button('Modifier Panier QA'))
    await user.click(button('Enregistrer l’offre'))
    expect(api.saveOffer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'Panier QA', discountPrice: 5, imageURL: '', pickupStart: '17:00', allergenInfo: 'Gluten',
    }), 'offer')
    const [payload] = api.saveOffer.mock.calls[0]
    expect(payload).not.toHaveProperty('adminDisabled')
    expect(payload).not.toHaveProperty('offerType')
  })

  it('vérifie un QR côté serveur, montre la réservation puis confirme la récupération une seule fois', async () => {
    const pickup = { reservationId: 'booking', offerName: 'Panier QA', quantity: 2, studentName: 'Étudiant QA',
      paymentStatus: 'paid', status: 'confirmed', pickupStatus: 'awaiting_pickup' }
    api.checkQr.mockResolvedValue({ data: pickup })
    let finish
    api.verifyQr.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const user = await connect(merchant, 'pickup')
    await user.type(await screen.findByLabelText('Code de retrait'), 'code-simule')
    await user.click(button('Vérifier le retrait'))
    expect(await screen.findByText('Réservation vérifiée avec succès !')).toBeVisible()
    expect(api.checkQr).toHaveBeenCalledExactlyOnceWith('code-simule')
    expect(api.verifyQr).not.toHaveBeenCalled()
    expect(screen.getByText('Étudiant QA')).toBeVisible()
    expect(screen.getByText('2 × Panier QA')).toBeVisible()
    expect(screen.getByText('En attente de retrait')).toBeVisible()
    await user.dblClick(button('Confirmer la récupération'))
    finish({ data: { ...pickup, status: 'completed', pickupStatus: 'completed', ecoPointsEarned: 20 } })
    expect(await screen.findByText('Récupération confirmée')).toBeVisible()
    expect(screen.getByText('20 EcoPoints attribués à l’étudiant.')).toBeVisible()
    expect(screen.getByText('Récupérée')).toBeVisible()
    expect(api.verifyQr).toHaveBeenCalledExactlyOnceWith('code-simule')
  })

  it.each([
    ['Invalid QR Code.', 'QR Code invalide.'],
    ['Invalid or expired QR Code.', 'QR Code invalide ou expiré.'],
    ['Reservation not found.', 'Réservation introuvable.'],
    ['Reservation is not paid.', 'Paiement non confirmé : le retrait ne peut pas être validé.'],
    ['Reservation has already been picked up.', 'Réservation déjà récupérée.'],
    ['QR Code has already been used.', 'QR Code déjà utilisé.'],
  ])('affiche un message clair pour un QR refusé : %s', async (server, shown) => {
    api.checkQr.mockRejectedValue({ response: { status: server.includes('not found') ? 404 : 400, data: { message: server } } })
    const user = await connect(merchant, 'pickup')
    await user.type(await screen.findByLabelText('Code de retrait'), 'code-simule')
    await user.click(button('Vérifier le retrait'))
    expect(await screen.findByRole('alert')).toHaveTextContent(shown)
    expect(screen.queryByRole('button', { name: 'Confirmer la récupération' })).toBeNull()
    expect(api.verifyQr).not.toHaveBeenCalled()
  })

  it('désactive et réactive une offre avec un motif envoyé uniquement après confirmation', async () => {
    api.adminOffers.mockResolvedValue({ data: [offer] })
    api.adminOffer.mockResolvedValue({ data: { offer, shop } })
    api.moderate.mockImplementation(async (_, payload) => {
      api.adminOffer.mockResolvedValue({ data: { offer: { ...offer, adminDisabled: payload.adminDisabled }, shop } })
    })
    const user = await connect(admin, 'offers')
    await user.click(await screen.findByRole('button', { name: 'Voir l’offre Panier QA' }))
    await user.click(await screen.findByRole('button', { name: 'Désactiver l’offre' }))
    await user.type(screen.getByLabelText('Motif (facultatif)'), 'Contrôle QA')
    expect(api.moderate).not.toHaveBeenCalled()
    await user.click(button('Confirmer'))
    expect(api.moderate).toHaveBeenCalledExactlyOnceWith('offer', { adminDisabled: true, reason: 'Contrôle QA' })
    await user.click(await screen.findByRole('button', { name: 'Réactiver l’offre' }))
    await user.click(button('Confirmer'))
    expect(api.moderate).toHaveBeenLastCalledWith('offer', { adminDisabled: false })
  })

  it('filtre les commerces par rayon et accède aux offres du commerce', async () => {
    api.nearby.mockResolvedValue({ data: [{ ...shop, distanceKm: 1.2, latitude: 36.8, longitude: 10.2, offersCount: 1 }] })
    const user = await connect(student)
    await user.click(link('Campus Radar'))
    await user.selectOptions(await screen.findByLabelText('Rayon'), '5')
    await waitFor(() => expect(api.nearby).toHaveBeenLastCalledWith({ lat: 36.8065, lng: 10.1815, radius: 5 }))
    await user.click((await screen.findAllByRole('button', { name: 'Voir les offres de Cantine QA' }))[0])
    await waitFor(() => expect(api.catalog).toHaveBeenLastCalledWith({ shopId: 'shop' }))
  })

  it('charge les EcoPoints et distingue les économies absentes d’un montant nul en français', async () => {
    const user = await connect(student, 'points')
    expect(await screen.findByText(/10 points par portion/)).toBeVisible()
    expect(screen.getByText(/\+20 EcoPoints/)).toBeVisible()
    await user.click(link('Impact'))
    expect(await screen.findByText('23 nov.')).toBeVisible()
    expect(screen.getByText(/prix initial indisponible/i)).toBeVisible()
    await user.selectOptions(screen.getByLabelText('Période'), 'monthly')
    expect(screen.getByText(/nov\. 2026/)).toBeVisible()
    expect(screen.getByText(/0 DT/)).toBeVisible()
  })

  it('relance le tableau d’impact après une panne réseau sans perdre le rôle', async () => {
    api.dashboard.mockRejectedValueOnce(new Error('network timeout'))
    const user = await connect(admin)
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de joindre')
    await user.click(button('Réessayer'))
    expect(await screen.findByText('Commerces participants')).toBeVisible()
    expect(api.dashboard).toHaveBeenCalledTimes(2)
  })

  it('distingue les offres disponibles, épuisées, expirées et modérées', async () => {
    const records = [
      { ...offer, id: 'open', name: 'Ouverte', status: 'active' },
      { ...offer, id: 'empty', name: 'Sans stock', availableQuantity: 0 },
      { ...offer, id: 'expired', name: 'Hors délai', pickupEnd: '2000-01-01T14:00:00Z', isExpired: false },
      { ...offer, id: 'disabled', name: 'Modérée', adminDisabled: true, isExpired: true },
    ]
    api.merchantOffers.mockResolvedValue({ data: records })
    await connect(merchant, 'offers')
    for (const [name, status] of [['Ouverte', /Disponible/], ['Sans stock', 'Épuisée'], ['Hors délai', 'Expirée'], ['Modérée', 'Désactivée par l’administration']]) {
      const card = (await screen.findByRole('heading', { name })).closest('article')
      expect(within(card).getByText(status)).toBeVisible()
      if (name !== 'Ouverte') expect(within(card).queryByText(/Disponible/)).toBeNull()
    }
  })

  it('affiche les économies partielles à partir du total fiable plutôt que du champ historique', async () => {
    api.dashboard.mockResolvedValue({ data: { impact: { recoveredOrders: 2, portions: 4, savings: 14, missingSavings: 1, moneySaved: 28 } } })
    await connect(student, 'dashboard')
    expect(await screen.findByText('14 DT')).toBeVisible()
    expect(screen.getByText(/Prix initial indisponible pour 1 réservation/)).toBeVisible()
    expect(screen.queryByText('28 DT')).toBeNull()
  })

  it('réserve l’inscription aux comptes étudiant et commerçant', async () => {
    api.register.mockResolvedValue({ user: { ...merchant, status: 'pending' } })
    const user = userEvent.setup()
    render(<App />)
    await user.click(button('Inscription'))
    expect(screen.queryByRole('option', { name: 'Administrateur' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Nom complet'), { target: { value: 'Commerce simulé' } })
    await user.selectOptions(screen.getByLabelText('Type de compte'), 'merchant')
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'merchant@fixture.test' } })
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'fixture-password' } })
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'fixture-password' } })
    await user.click(button('Créer mon compte'))
    expect(await screen.findByText(/Connectez-vous pour enregistrer votre commerce/)).toBeVisible()
    expect(api.register).toHaveBeenCalledExactlyOnceWith({
      role: 'merchant', fullName: 'Commerce simulé', email: 'merchant@fixture.test', password: 'fixture-password',
    })
  })

  it('refuse l’inscription si les mots de passe sont différents', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(button('Inscription'))
    fireEvent.change(screen.getByLabelText('Nom complet'), { target: { value: 'Étudiante simulée' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'student@fixture.test' } })
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'fixture-password' } })
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'autre-password' } })
    await user.click(button('Créer mon compte'))
    expect(await screen.findByText('Les mots de passe ne correspondent pas.')).toBeVisible()
    expect(screen.getByLabelText('Confirmer le mot de passe')).toHaveAttribute('aria-invalid', 'true')
    expect(api.register).not.toHaveBeenCalled()
  })

  it('n’envoie qu’une seule création de compte malgré les clics répétés', async () => {
    let finish
    api.register.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const user = userEvent.setup()
    render(<App />)
    await user.click(button('Inscription'))
    fireEvent.change(screen.getByLabelText('Nom complet'), { target: { value: 'Étudiante simulée' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'student@fixture.test' } })
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'fixture-password' } })
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'fixture-password' } })
    const submit = button('Créer mon compte')
    await user.dblClick(submit)
    fireEvent.click(submit)
    expect(await screen.findByRole('button', { name: /Création du compte/ })).toBeDisabled()
    expect(api.register).toHaveBeenCalledTimes(1)
    finish({ user: { status: 'active' } })
    expect(await screen.findByText(/Vous pouvez maintenant vous connecter/)).toBeVisible()
    expect(screen.getByLabelText('E-mail')).toHaveValue('student@fixture.test')
  })

  it('signale un nouveau compte à l’admin et le marque comme lu', async () => {
    api.notifications.mockResolvedValue({ data: [{
      id: 'n1', type: 'new_user', title: 'Nouveau compte créé', body: 'Un nouvel utilisateur vient de rejoindre CampusSave.',
      data: { fullName: 'Amira', role: 'student', status: 'active' }, read: false, createdAt: new Date().toISOString(),
    }] })
    api.readNotification.mockResolvedValue({ data: { id: 'n1', read: true } })
    const user = await connect(admin, 'notifications')
    expect(await screen.findByRole('button', { name: 'Notifications, 1 non lue' })).toBeVisible()
    expect(screen.getByText('NEW')).toBeVisible()
    expect(screen.getByText('Amira · Étudiant · Actif')).toBeVisible()
    await user.click(button('Marquer comme lu'))
    expect(api.readNotification).toHaveBeenCalledExactlyOnceWith('n1')
    expect(await screen.findByText('Vous êtes à jour.')).toBeVisible()
    expect(screen.queryByText('NEW')).toBeNull()
    expect(button('Notifications')).toBeVisible()
  })

  it('montre à l’étudiant ses propres notifications de paiement et de récupération', async () => {
    api.notifications.mockResolvedValue({ data: [
      { id: 'payment_confirmed_p1', type: 'payment_confirmed', title: 'Paiement confirmé', read: false,
        body: 'Votre paiement a été effectué avec succès. Votre réservation est confirmée.', createdAt: new Date().toISOString() },
      { id: 'reservation_completed_booking', type: 'reservation_completed', title: 'Récupération confirmée', read: true,
        body: 'Votre commande a été récupérée avec succès.', createdAt: new Date().toISOString() },
    ] })
    const user = await connect(student, 'bookings')
    expect(await screen.findByRole('button', { name: 'Notifications, 1 non lue' })).toBeVisible()
    await user.click(link('Notifications'))
    expect(await screen.findByText('Paiement confirmé')).toBeVisible()
    expect(screen.getByText('Récupération confirmée')).toBeVisible()
    expect(screen.queryByText(/inscriptions/)).toBeNull()
  })

  it('affiche et masque le mot de passe sans effacer la saisie', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(button('Connexion'))
    const field = screen.getByLabelText('Mot de passe')
    fireEvent.change(field, { target: { value: 'secret-value' } })
    expect(field).toHaveAttribute('type', 'password')
    await user.click(button('Afficher le mot de passe'))
    expect(field).toHaveAttribute('type', 'text')
    expect(field).toHaveValue('secret-value')
    await user.click(button('Masquer le mot de passe'))
    expect(field).toHaveAttribute('type', 'password')
  })

  it('réserve l’espace commerçant non approuvé à l’inscription du commerce', async () => {
    api.myShop.mockRejectedValue({ response: { status: 404 } })
    api.saveShop.mockImplementation(async () => {
      api.myShop.mockResolvedValue({ data: { ...shop, status: 'pending' } })
    })
    const user = await connect({ ...merchant, status: 'pending' }, 'offers')
    expect(screen.queryByRole('link', { name: 'Mes offres' })).toBeNull()
    await user.type(await screen.findByLabelText('Nom du commerce'), shop.name)
    await user.type(screen.getByLabelText('Adresse'), 'Tunis')
    await user.type(screen.getByLabelText('Téléphone'), '12345678')
    await user.click(button('Enregistrer le commerce'))
    expect(await screen.findByText('En attente', { exact: true })).toBeVisible()
    expect(api.saveShop).toHaveBeenCalledWith(expect.objectContaining({ name: shop.name, address: 'Tunis' }), false)
    expect(api.merchantOffers).not.toHaveBeenCalled()
  })

  it('réactive seulement les comptes que le serveur autorise à gérer', async () => {
    api.users.mockResolvedValue({ users: [admin, student] })
    api.user.mockResolvedValue({ user: admin })
    api.userStatus.mockResolvedValue({})
    const user = await connect(admin, 'users')
    await user.click(await screen.findByRole('button', { name: 'Voir le profil de Admin QA' }))
    await within(await screen.findByRole('dialog')).findByText('Admin QA')
    expect(screen.queryByRole('button', { name: 'Suspendre le compte' })).toBeNull()
    await user.click(button('Fermer'))
    api.user.mockResolvedValue({ user: { ...student, status: 'suspended' } })
    await user.click(button('Voir le profil de Étudiant QA'))
    await user.click(await screen.findByRole('button', { name: 'Réactiver le compte' }))
    await user.click(button('Confirmer'))
    expect(api.userStatus).toHaveBeenCalledExactlyOnceWith('student', 'active')
  })

  it('ne relance pas automatiquement un paiement Mock dont la confirmation est incertaine', async () => {
    const user = await connect(student, 'bookings')
    api.paymentConfig.mockResolvedValue({ data: { mode: 'mock' } })
    api.initiatePayment.mockResolvedValue({ data: { mode: 'mock', paymentId: 'payment' } })
    api.confirmPayment.mockRejectedValue(new Error('network timeout'))
    api.payment.mockResolvedValue({ data: { status: 'paid', mode: 'mock' } })
    await user.click(await screen.findByRole('button', { name: 'Voir la réservation' }))
    await user.click(button('Procéder au paiement'))
    await user.click(await screen.findByRole('button', { name: 'Confirmer le paiement simulé' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Résultat incertain')
    expect(screen.queryByRole('button', { name: 'Confirmer le paiement simulé' })).toBeNull()
    await user.click(button('Vérifier le statut du paiement'))
    expect(await screen.findByText('Paiement effectué avec succès !')).toBeVisible()
    expect(api.initiatePayment).toHaveBeenCalledTimes(1)
    expect(api.confirmPayment).toHaveBeenCalledTimes(1)
  })
})

describe('Retour depuis DHMAD Sandbox', () => {
  const PENDING = 'campussave_pending_payment'
  const remember = () => localStorage.setItem(PENDING, JSON.stringify({ paymentId: 'pay-1', reservationId: 'booking', at: Date.now() }))
  const paidBooking = { ...booking, status: 'confirmed', paymentStatus: 'paid', shopName: 'Cantine QA' }

  it('mémorise le paiement juste avant la redirection vers DHMAD', async () => {
    const user = await connect(student, 'bookings')
    api.paymentConfig.mockResolvedValue({ data: { mode: 'sandbox' } })
    api.myPayments.mockResolvedValue({ data: [] })
    api.initiatePayment.mockResolvedValue({ data: { mode: 'sandbox', paymentId: 'pay-9', payUrl: 'https://sandbox.dhmad.tn/checkout/x' } })
    await user.click(await screen.findByRole('button', { name: 'Voir la réservation' }))
    await user.click(button('Procéder au paiement'))
    await user.click(await screen.findByRole('button', { name: 'Payer avec DHMAD Sandbox' }))
    await waitFor(() => expect(JSON.parse(localStorage.getItem(PENDING))).toMatchObject({ paymentId: 'pay-9', reservationId: 'booking' }))
    expect(api.initiatePayment).toHaveBeenCalledExactlyOnceWith('booking')
  })

  it('vérifie le paiement au retour sans déconnecter, affiche le succès, notifie et ouvre la réservation', async () => {
    remember()
    api.notifications.mockResolvedValue({ data: [] })
    api.verifyPayment.mockResolvedValue({ data: { paymentId: 'pay-1', status: 'paid' } })
    api.payment.mockResolvedValue({ data: { paymentId: 'pay-1', reservationId: 'booking', amount: 10, paidAt: '2026-12-06T10:00:00.000Z' } })
    api.myReservations.mockResolvedValue({ data: [paidBooking] })
    api.qr.mockResolvedValue({ data: { qrCode: 'data:image/png;base64,AAAA' } })
    const user = await connect(student)
    expect(await screen.findByText('Paiement effectué avec succès !')).toBeVisible()
    expect(screen.getByText(/Votre réservation est confirmée/)).toBeVisible()
    expect(screen.getByText('Montant payé').nextSibling).toHaveTextContent('10')
    expect(screen.getByText('Référence de réservation').nextSibling).toHaveTextContent('booking')
    expect(screen.getByText('Offre').nextSibling).toHaveTextContent('Panier QA')
    expect(screen.getByText('Commerçant').nextSibling).toHaveTextContent('Cantine QA')
    expect(screen.getByText('Statut du paiement').nextSibling).toHaveTextContent('Payé')
    expect(localStorage.getItem(tokenKey)).toBe('simulated-token')
    expect(localStorage.getItem(PENDING)).toBeNull()
    await waitFor(() => expect(api.notifications.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(api.verifyPayment).toHaveBeenCalledExactlyOnceWith('pay-1')
    await user.click(button('Voir ma réservation'))
    const panel = await screen.findByRole('region', { name: 'Mon QR Code de récupération' })
    expect(await within(panel).findByRole('img', { name: /QR Code de récupération/ })).toBeVisible()
    expect(screen.getByText('Étudiant QA · Étudiant')).toBeInTheDocument()
  })

  it('attend la confirmation réelle de DHMAD avant d’afficher le succès', async () => {
    remember()
    api.verifyPayment.mockResolvedValue({ data: { status: 'pending' } })
    const user = await connect(student)
    expect(await screen.findByText('Paiement en attente de confirmation')).toBeVisible()
    expect(screen.queryByText('Paiement effectué avec succès !')).toBeNull()
    expect(localStorage.getItem(PENDING)).not.toBeNull()
    api.verifyPayment.mockResolvedValue({ data: { status: 'paid' } })
    api.payment.mockResolvedValue({ data: { reservationId: 'booking', amount: 10 } })
    await user.click(button('Vérifier à nouveau'))
    expect(await screen.findByText('Paiement effectué avec succès !')).toBeVisible()
    expect(api.verifyPayment).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['failed', 'Le paiement n’a pas abouti'],
    ['cancelled', 'Paiement annulé'],
    ['expired', 'Lien de paiement expiré'],
  ])('explique un paiement %s et ramène à la réservation', async (status, title) => {
    remember()
    api.verifyPayment.mockResolvedValue({ data: { status } })
    const user = await connect(student)
    expect(await screen.findByText(title)).toBeVisible()
    expect(localStorage.getItem(PENDING)).toBeNull()
    await user.click(button('Revenir à ma réservation'))
    expect(await screen.findByRole('button', { name: 'Procéder au paiement' })).toBeVisible()
  })

  it('garde le paiement à vérifier après une erreur réseau au retour', async () => {
    remember()
    api.verifyPayment.mockRejectedValue(new Error('network'))
    await connect(student)
    expect(await screen.findByText('Vérification impossible pour le moment')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Vérifier à nouveau' })).toBeVisible()
    expect(localStorage.getItem(PENDING)).not.toBeNull()
    expect(localStorage.getItem(tokenKey)).toBe('simulated-token')
  })

  it.each([
    ['session expirée', 'Session expired. Please log in again.'],
    ['token révoqué', 'Session ended (logged out). Please log in again.'],
  ])('après une %s, demande la connexion puis vérifie le paiement', async (_, message) => {
    remember()
    localStorage.setItem(tokenKey, 'old-token')
    api.me.mockRejectedValueOnce({ response: { status: 401, data: { message } } }).mockResolvedValue({ user: student })
    api.login.mockResolvedValue({ user: student, tokens: { idToken: 'new-token' } })
    api.verifyPayment.mockResolvedValue({ data: { status: 'paid' } })
    api.payment.mockResolvedValue({ data: { reservationId: 'booking', amount: 10 } })
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Connexion' })).toBeEnabled()
    expect(localStorage.getItem(tokenKey)).toBeNull()
    expect(api.verifyPayment).not.toHaveBeenCalled()
    expect(localStorage.getItem(PENDING)).not.toBeNull()
    await user.click(button('Connexion'))
    await user.type(screen.getByLabelText('E-mail'), 'student@example.test')
    await user.type(screen.getByLabelText('Mot de passe'), 'mock-password')
    await user.click(button('Se connecter'))
    expect(await screen.findByText('Paiement effectué avec succès !')).toBeVisible()
    expect(api.verifyPayment).toHaveBeenCalledExactlyOnceWith('pay-1')
  })

  it('retrouve les données Radar après une erreur réseau et un refus de géolocalisation', async () => {
    api.nearby.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ data: [] })
    const original = Object.getOwnPropertyDescriptor(navigator, 'geolocation')
    Object.defineProperty(navigator, 'geolocation', { configurable: true,
      value: { getCurrentPosition: (_, onError) => onError() } })
    try {
      const user = await connect(student)
      await user.click(link('Campus Radar'))
      expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de joindre')
      await user.click(button('Réessayer'))
      expect(await screen.findByText('Aucun commerce approuvé dans ce rayon.')).toBeVisible()
      await user.click(button('Me localiser'))
      expect(await screen.findByText(/Position refusée/)).toBeVisible()
      expect(screen.getByRole('button', { name: 'Rechercher ces coordonnées' })).toBeEnabled()
      expect(api.nearby).toHaveBeenCalledTimes(2)
    } finally {
      if (original) Object.defineProperty(navigator, 'geolocation', original)
      else delete navigator.geolocation
    }
  })

  it('applique les deux thèmes, persiste le choix et conserve la session', async () => {
    const user = await connect(student)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    await user.click(button('Activer le mode nuit'))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(tokenKey)).toBe('simulated-token')
    cleanup()
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Activer le mode jour' })).toBeVisible()
    await user.click(button('Activer le mode jour'))
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  })
})
