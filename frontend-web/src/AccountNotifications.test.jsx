import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { api, tokenKey } from './services/api'

// Simulated API only: no real password change, no real e-mail, no real network.
vi.mock('./services/api', async importOriginal => {
  const module = await importOriginal()
  return { ...module, api: Object.fromEntries(Object.keys(module.api).map(name => [name, vi.fn()])) }
})
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }) => <div>{children}</div>, Marker: () => null, Popup: () => null,
  TileLayer: () => null, useMap: () => ({ getCenter: () => ({ lat: 36.8, lng: 10.2 }) }),
}))

const student = { uid: 'student', role: 'student', status: 'active', fullName: 'Étudiant QA', email: 'etu@fixture.test' }
const merchant = { uid: 'merchant', role: 'merchant', status: 'active', fullName: 'Commerce QA' }
const admin = { uid: 'admin', role: 'admin', status: 'active', fullName: 'Admin QA' }
const booking = { reservationId: 'booking', offerId: 'offer', offerName: 'Panier QA', quantity: 1, totalPrice: 5,
  status: 'confirmed', paymentStatus: 'paid', pickupStart: '17:00', pickupEnd: '19:00' }
const button = name => screen.getByRole('button', { name })
const deferred = () => { let resolve, reject; const promise = new Promise((ok, ko) => { resolve = ok; reject = ko }); return { promise, resolve, reject } }
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString()

async function connect(role, page) {
  localStorage.setItem(tokenKey, 'simulated-token')
  api.me.mockResolvedValue({ user: role })
  if (page) history.replaceState(null, '', '#' + page)
  const interaction = userEvent.setup()
  const view = render(<App />)
  await screen.findByText(role.fullName + ' · ' +
    ({ student: 'Étudiant', merchant: 'Commerçant', admin: 'Administrateur' })[role.role])
  return { user: interaction, view }
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  api.catalog.mockResolvedValue({ data: [] })
  api.notifications.mockResolvedValue({ data: [] })
  api.profile.mockResolvedValue({ user: student })
  api.myReservations.mockResolvedValue({ data: [booking] })
  api.merchantReservations.mockResolvedValue({ data: [] })
  api.users.mockResolvedValue({ data: [] })
  api.myShop.mockResolvedValue({ data: { id: 'shop', name: 'Cantine QA', status: 'approved' } })
  api.dashboard.mockResolvedValue({ data: {} })
})
afterEach(() => cleanup())

// ---------------------------------------------------------------- password change
describe('Modifier le mot de passe (profil, carte Sécurité)', () => {
  async function openSecurity() {
    const session = await connect(student, 'profile')
    const card = (await screen.findByRole('heading', { name: 'Sécurité' })).closest('article')
    const form = within(card)
    const fill = (current, next, confirm) => {
      fireEvent.change(form.getByLabelText('Mot de passe actuel'), { target: { value: current } })
      fireEvent.change(form.getByLabelText('Nouveau mot de passe'), { target: { value: next } })
      fireEvent.change(form.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: confirm } })
    }
    return { ...session, form, fill, submit: () => form.getByRole('button', { name: 'Enregistrer les modifications' }) }
  }

  it('exige tous les champs, en français, sans appeler le serveur', async () => {
    const { user, form, submit } = await openSecurity()
    await user.click(submit())
    expect(form.getByText('Indiquez votre mot de passe actuel.')).toBeVisible()
    expect(form.getByText('Indiquez un nouveau mot de passe.')).toBeVisible()
    expect(form.getByText('Confirmez le nouveau mot de passe.')).toBeVisible()
    expect(api.changePassword).not.toHaveBeenCalled()
  })

  it('applique la politique : 8 caractères, confirmation identique, différent de l’actuel', async () => {
    const { user, form, fill, submit } = await openSecurity()
    fill('ancien-mdp', 'court', 'court')
    await user.click(submit())
    expect(form.getByText('Au moins 8 caractères.')).toBeVisible()
    fill('ancien-mdp', 'nouveau-mdp', 'autre-mdp')
    await user.click(submit())
    expect(form.getByText('Les mots de passe ne correspondent pas.')).toBeVisible()
    fill('meme-mdp-1', 'meme-mdp-1', 'meme-mdp-1')
    await user.click(submit())
    expect(form.getByText('Le nouveau mot de passe doit être différent de l’actuel.')).toBeVisible()
    expect(api.changePassword).not.toHaveBeenCalled()
  })

  it('a un bouton œil par champ qui ne vide pas la saisie', async () => {
    const { user, form, fill } = await openSecurity()
    fill('ancien-mdp', 'nouveau-mdp', 'nouveau-mdp')
    const eyes = form.getAllByRole('button', { name: 'Afficher le mot de passe' })
    expect(eyes).toHaveLength(3)
    await user.click(eyes[1])
    expect(form.getByLabelText('Nouveau mot de passe')).toHaveAttribute('type', 'text')
    expect(form.getByLabelText('Nouveau mot de passe')).toHaveValue('nouveau-mdp')
    expect(form.getByLabelText('Mot de passe actuel')).toHaveAttribute('type', 'password')
  })

  it('réussit : un seul envoi, bouton désactivé, champs vidés, nouveau jeton, toujours connecté', async () => {
    const pending = deferred()
    api.changePassword.mockReturnValue(pending.promise)
    const { user, form, fill, submit } = await openSecurity()
    fill('ancien-mdp', 'nouveau-mdp', 'nouveau-mdp')
    await user.dblClick(submit())
    fireEvent.click(form.getByRole('button', { name: /Enregistrement/ }))
    expect(form.getByRole('button', { name: /Enregistrement/ })).toBeDisabled()
    expect(api.changePassword).toHaveBeenCalledTimes(1)
    expect(api.changePassword).toHaveBeenCalledWith({ currentPassword: 'ancien-mdp', newPassword: 'nouveau-mdp' })
    await act(async () => pending.resolve({ success: true, tokens: { idToken: 'renewed-token' } }))
    expect(await form.findByText('Mot de passe modifié. Vous êtes toujours connecté.')).toBeVisible()
    for (const label of ['Mot de passe actuel', 'Nouveau mot de passe', 'Confirmer le nouveau mot de passe'])
      expect(form.getByLabelText(label)).toHaveValue('')
    expect(localStorage.getItem(tokenKey)).toBe('renewed-token')
    expect(screen.getByText('Étudiant QA · Étudiant')).toBeVisible()
    // No password anywhere in the browser storage.
    const stored = JSON.stringify({ ...localStorage })
    expect(stored).not.toContain('ancien-mdp')
    expect(stored).not.toContain('nouveau-mdp')
  })

  it('signale un mot de passe actuel incorrect sans déconnecter', async () => {
    api.changePassword.mockRejectedValue({ response: { status: 400, data: { message: 'Current password is incorrect.' } } })
    const { user, form, fill, submit } = await openSecurity()
    fill('faux-mdp-1', 'nouveau-mdp', 'nouveau-mdp')
    await user.click(submit())
    expect(await form.findByText('Le mot de passe actuel est incorrect.')).toBeVisible()
    expect(localStorage.getItem(tokenKey)).toBe('simulated-token')
    expect(screen.getByText('Étudiant QA · Étudiant')).toBeVisible()
    expect(form.getByLabelText('Nouveau mot de passe')).toHaveValue('nouveau-mdp')
  })

  it('signale un mot de passe jugé trop faible par Firebase', async () => {
    api.changePassword.mockRejectedValue({ response: { status: 400, data: { message: 'Password is too weak.' } } })
    const { user, form, fill, submit } = await openSecurity()
    fill('ancien-mdp', 'aaaaaaaa', 'aaaaaaaa')
    await user.click(submit())
    expect(await form.findByText(/Ce mot de passe est trop faible/)).toBeVisible()
  })

  it('signale une erreur réseau', async () => {
    api.changePassword.mockRejectedValue(new Error('Network Error'))
    const { user, form, fill, submit } = await openSecurity()
    fill('ancien-mdp', 'nouveau-mdp', 'nouveau-mdp')
    await user.click(submit())
    expect(await form.findByText('Impossible de joindre le serveur. Vérifiez votre connexion puis réessayez.')).toBeVisible()
    expect(submit()).toBeEnabled()
  })

  it('gère une session expirée : retour à l’accueil avec le message de reconnexion', async () => {
    api.changePassword.mockImplementation(async () => {
      // What the axios interceptor does on a 401 for the current token.
      localStorage.removeItem(tokenKey)
      window.dispatchEvent(new Event('campussave:expired'))
      throw { response: { status: 401, data: { message: 'Session expired. Please log in again.' } } }
    })
    const { user, fill, submit } = await openSecurity()
    fill('ancien-mdp', 'nouveau-mdp', 'nouveau-mdp')
    await user.click(submit())
    expect(await screen.findByText('Votre session a expiré. Connectez-vous à nouveau.')).toBeVisible()
    expect(button('Connexion')).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Sécurité' })).toBeNull()
  })
})

// ---------------------------------------------------------------- forgot password
describe('Mot de passe oublié', () => {
  async function openForgot(email = '') {
    const user = userEvent.setup()
    render(<App />)
    await user.click(button('Connexion'))
    if (email) fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: email } })
    await user.click(button('Mot de passe oublié ?'))
    const dialog = screen.getByRole('dialog', { name: 'Réinitialiser mon mot de passe' })
    return { user, dialog: within(dialog) }
  }

  it('ouvre l’écran de réinitialisation depuis la connexion, e-mail repris', async () => {
    const { dialog } = await openForgot('etu@fixture.test')
    expect(dialog.getByText('Entrez votre adresse e-mail pour recevoir un lien de réinitialisation.')).toBeVisible()
    expect(dialog.getByLabelText('Adresse e-mail')).toHaveValue('etu@fixture.test')
    expect(dialog.getByRole('button', { name: 'Envoyer le lien' })).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Retour à la connexion' })).toBeVisible()
  })

  it('valide le format de l’e-mail avant tout envoi', async () => {
    const { user, dialog } = await openForgot()
    await user.click(dialog.getByRole('button', { name: 'Envoyer le lien' }))
    expect(dialog.getByText('Indiquez votre adresse e-mail.')).toBeVisible()
    fireEvent.change(dialog.getByLabelText('Adresse e-mail'), { target: { value: 'pas-un-email' } })
    await user.click(dialog.getByRole('button', { name: 'Envoyer le lien' }))
    expect(dialog.getByText(/Adresse e-mail invalide/)).toBeVisible()
    expect(api.forgotPassword).not.toHaveBeenCalled()
  })

  it('bloque les doubles envois et affiche une réponse générique', async () => {
    const pending = deferred()
    api.forgotPassword.mockReturnValue(pending.promise)
    const { user, dialog } = await openForgot()
    fireEvent.change(dialog.getByLabelText('Adresse e-mail'), { target: { value: '  inconnu@fixture.test ' } })
    await user.dblClick(dialog.getByRole('button', { name: 'Envoyer le lien' }))
    expect(dialog.getByRole('button', { name: /Envoi/ })).toBeDisabled()
    expect(api.forgotPassword).toHaveBeenCalledExactlyOnceWith('inconnu@fixture.test')
    await act(async () => pending.resolve({ success: true }))
    expect(await dialog.findByText(/Si un compte CampusSave existe pour cette adresse/)).toBeVisible()
    const sent = dialog.getByRole('button', { name: 'Lien envoyé' })
    expect(sent).toBeDisabled()
    fireEvent.click(sent)
    expect(api.forgotPassword).toHaveBeenCalledTimes(1)
    // The message never says whether the account exists.
    expect(dialog.queryByText(/introuvable|n’existe pas|aucun compte/i)).toBeNull()
  })

  it('affiche la limite de demandes et l’erreur réseau', async () => {
    api.forgotPassword.mockRejectedValueOnce({ response: { status: 429,
      data: { message: 'Trop de demandes de réinitialisation. Réessayez dans quelques minutes.' } } })
    api.forgotPassword.mockRejectedValueOnce(new Error('Network Error'))
    const { user, dialog } = await openForgot('etu@fixture.test')
    await user.click(dialog.getByRole('button', { name: 'Envoyer le lien' }))
    expect(await dialog.findByText(/Trop de demandes de réinitialisation/)).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Envoyer le lien' }))
    expect(await dialog.findByText(/Impossible de joindre le serveur/)).toBeVisible()
  })

  it('revient à la connexion', async () => {
    const { user, dialog } = await openForgot('etu@fixture.test')
    await user.click(dialog.getByRole('button', { name: 'Retour à la connexion' }))
    expect(screen.getByRole('dialog', { name: 'Connexion' })).toBeVisible()
    expect(screen.getByLabelText('E-mail')).toHaveValue('etu@fixture.test')
  })
})

// ---------------------------------------------------------------- notification center
describe('Centre de notifications', () => {
  const studentItems = [
    { id: 'old', type: 'reservation_completed', title: 'Récupération confirmée', body: 'Commande récupérée.',
      read: true, createdAt: minutesAgo(600), data: { reservationId: 'booking' } },
    { id: 'new', type: 'payment_confirmed', title: 'Paiement confirmé', body: 'Votre réservation est confirmée.',
      read: false, createdAt: minutesAgo(5), data: { reservationId: 'booking' } },
    { id: 'mid', type: 'reservation_confirmed', title: 'Réservation confirmée', body: 'Le commerçant a confirmé.',
      read: false, createdAt: minutesAgo(60), data: { reservationId: 'booking' } },
  ]
  async function openPanel(role, items, page) {
    api.notifications.mockResolvedValue({ data: items })
    const session = await connect(role, page)
    const unread = items.filter(item => !item.read).length
    const bell = await screen.findByRole('button', { name: unread ? `Notifications, ${unread} non lue${unread > 1 ? 's' : ''}` : 'Notifications' })
    await session.user.click(bell)
    const panel = within(screen.getByRole('region', { name: 'Centre de notifications' }))
    return { ...session, bell, panel }
  }

  it('affiche la cloche, le panneau, le nombre de non lues et la liste du plus récent au plus ancien', async () => {
    const { panel, bell } = await openPanel(student, studentItems)
    expect(bell).toHaveAttribute('aria-expanded', 'true')
    expect(within(bell).getByText('2')).toBeVisible()
    expect(panel.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    expect(panel.getByText('2 non lues')).toBeVisible()
    const items = panel.getAllByRole('listitem')
    expect(items.map(item => item.querySelector('.cs-notif-title').textContent))
      .toEqual(['Paiement confirmé', 'Réservation confirmée', 'Récupération confirmée'])
    expect(within(items[0]).getByRole('img', { name: 'Paiement confirmé' })).toBeVisible()
    expect(within(items[0]).getByText('Votre réservation est confirmée.')).toBeVisible()
    expect(within(items[0]).getByText('Non lue')).toBeVisible()
    expect(within(items[2]).getByText('Lue')).toBeVisible()
    expect(items[0].querySelector('time')).toHaveAttribute('dateTime', studentItems[1].createdAt)
  })

  it('n’affiche aucun badge à 0 et « 99+ » au-delà de 99', async () => {
    api.notifications.mockResolvedValue({ data: [] })
    const first = await connect(student)
    const bell = await screen.findByRole('button', { name: 'Notifications' })
    expect(bell.querySelector('.cs-count')).toBeNull()
    first.view.unmount()
    const many = Array.from({ length: 120 }, (_, index) => ({ id: 'n' + index, type: 'payment_confirmed',
      title: 'Paiement confirmé', body: '', read: false, createdAt: minutesAgo(index) }))
    api.notifications.mockResolvedValue({ data: many })
    await connect(student)
    const busy = await screen.findByRole('button', { name: 'Notifications, 120 non lues' })
    expect(within(busy).getByText('99+')).toBeVisible()
  })

  it('marque comme lu via le backend puis ouvre la réservation de l’étudiant', async () => {
    api.readNotification.mockResolvedValue({ data: { id: 'new', read: true } })
    const { user, panel } = await openPanel(student, studentItems)
    await user.click(panel.getByRole('button', { name: /Paiement confirmé/ }))
    expect(api.readNotification).toHaveBeenCalledExactlyOnceWith('new')
    expect(await screen.findByRole('heading', { name: 'Mes réservations' })).toBeVisible()
    expect(location.hash).toBe('#bookings')
    expect(screen.queryByRole('region', { name: 'Centre de notifications' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Notifications, 1 non lue' })).toBeVisible()
  })

  it('ne rappelle pas le backend pour une notification déjà lue', async () => {
    const { user, panel } = await openPanel(student, studentItems)
    await user.click(panel.getByRole('button', { name: /Récupération confirmée/ }))
    expect(api.readNotification).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Mes réservations' })).toBeVisible()
  })

  it('reste ouvert avec un message si le marquage échoue', async () => {
    api.readNotification.mockRejectedValue({ response: { status: 500 } })
    const { user, panel } = await openPanel(student, studentItems, 'profile')
    await user.click(panel.getByRole('button', { name: /Paiement confirmé/ }))
    expect(await panel.findByText(/Le serveur a rencontré une erreur/)).toBeVisible()
    expect(location.hash).toBe('#profile')
  })

  it('« Tout marquer comme lu » boucle sur la route existante puis disparaît', async () => {
    api.readNotification.mockResolvedValue({})
    const { user, panel } = await openPanel(student, studentItems)
    await user.click(panel.getByRole('button', { name: 'Tout marquer comme lu' }))
    await waitFor(() => expect(panel.getByText('Tout est lu')).toBeVisible())
    expect(api.readNotification.mock.calls.map(([key]) => key).sort()).toEqual(['mid', 'new'])
    expect(panel.queryByRole('button', { name: 'Tout marquer comme lu' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Notifications' }).querySelector('.cs-count')).toBeNull()
  })

  it('affiche les états chargement, vide et erreur', async () => {
    const pending = deferred()
    api.notifications.mockReturnValue(pending.promise)
    const { user } = await connect(student)
    await user.click(screen.getByRole('button', { name: 'Notifications' }))
    const panel = within(screen.getByRole('region', { name: 'Centre de notifications' }))
    expect(panel.getByText('Chargement des notifications…')).toBeVisible()
    await act(async () => pending.resolve({ data: [] }))
    expect(await panel.findByText('Aucune notification')).toBeVisible()
    expect(panel.queryByRole('button', { name: 'Tout marquer comme lu' })).toBeNull()
  })

  it('affiche une erreur de chargement avec « Réessayer »', async () => {
    api.notifications.mockRejectedValue(new Error('Network Error'))
    const { user } = await connect(student)
    await user.click(screen.getByRole('button', { name: 'Notifications' }))
    const panel = within(screen.getByRole('region', { name: 'Centre de notifications' }))
    expect(await panel.findByText(/Impossible de joindre le serveur/)).toBeVisible()
    api.notifications.mockResolvedValue({ data: studentItems })
    await user.click(panel.getByRole('button', { name: 'Réessayer' }))
    expect(await panel.findByText('Paiement confirmé')).toBeVisible()
  })

  it('ouvre les réservations reçues pour un commerçant', async () => {
    api.readNotification.mockResolvedValue({})
    const { user, panel } = await openPanel(merchant, [{ id: 'm1', type: 'reservation_paid', title: 'Réservation payée',
      body: 'Une réservation a été payée.', read: false, createdAt: minutesAgo(2), data: { reservationId: 'r1' } }])
    expect(panel.getByRole('img', { name: 'Réservation payée' })).toBeVisible()
    await user.click(panel.getByRole('button', { name: /Une réservation a été payée/ }))
    expect(api.readNotification).toHaveBeenCalledExactlyOnceWith('m1')
    expect(await screen.findByRole('heading', { name: 'Réservations reçues' })).toBeVisible()
  })

  it('ouvre la liste des utilisateurs pour un admin', async () => {
    api.readNotification.mockResolvedValue({})
    const { user, panel } = await openPanel(admin, [{ id: 'a1', type: 'new_user', title: 'Nouveau compte créé',
      body: 'Un nouvel utilisateur vient de rejoindre CampusSave.', read: false, createdAt: minutesAgo(1), data: {} }])
    expect(panel.getByRole('img', { name: 'Nouveau compte' })).toBeVisible()
    await user.click(panel.getByRole('button', { name: /Nouveau compte créé/ }))
    expect(await screen.findByRole('heading', { name: 'Utilisateurs' })).toBeVisible()
  })

  it('se ferme avec Échap et mène à la page complète', async () => {
    const { user, bell } = await openPanel(student, studentItems)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Centre de notifications' })).toBeNull()
    expect(bell).toHaveAttribute('aria-expanded', 'false')
    await user.click(bell)
    await user.click(screen.getByRole('button', { name: 'Voir toutes les notifications' }))
    expect(location.hash).toBe('#notifications')
  })

  it('n’utilise qu’un seul rafraîchissement et le nettoie au démontage', async () => {
    const { view } = await connect(student)
    await waitFor(() => expect(api.notifications).toHaveBeenCalledTimes(1))
    view.unmount()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(api.notifications).toHaveBeenCalledTimes(1)
  })
})
