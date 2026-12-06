
import axios from 'axios'

export const tokenKey = 'campussave_token'

// Public authentication routes: no session token sent, a 401 is not an expired session.
const publicAuth = ['/api/auth/login', '/api/auth/register', '/api/auth/forgot-password']

const http = axios.create({
  // Default: same origin. In development, Vite proxies /api to the backend
  // (see vite.config.js), so it also works through a Cloudflare tunnel.
  baseURL: import.meta.env.VITE_API_URL || '',
  timeout: 22000,
})

http.interceptors.request.use((request) => {
  const token = localStorage.getItem(tokenKey)

  if (
    token &&
    !publicAuth.includes(request.url)
  ) {
    request.headers.Authorization = 'Bearer ' + token
  }

  return request
})

http.interceptors.response.use(
  response => response,
  error => {
    if (
      error.response?.status === 401 &&
      !publicAuth.includes(error.config?.url) &&
      error.config?.headers?.Authorization ===
        'Bearer ' + localStorage.getItem(tokenKey)
    ) {
      localStorage.removeItem(tokenKey)
      window.dispatchEvent(new Event('campussave:expired'))
    }

    return Promise.reject(error)
  }
)

const request = (method, url, options = {}) =>
  http.request({
    method,
    url: '/api' + url,
    ...options,
  }).then(response => response.data)

const get = (path, params) =>
  request('get', path, { params })

const post = (path, data) =>
  request('post', path, { data })

const put = (path, data) =>
  request('put', path, { data })

const id = encodeURIComponent

export const api = {
  // Authentication
  login: data => post('/auth/login', data),
  register: data => post('/auth/register', data),
  me: () => get('/auth/me'),
  logout: () => post('/auth/logout'),
  // Password (Firebase Identity Toolkit, called by the backend)
  changePassword: data => post('/auth/change-password', data),
  forgotPassword: email => post('/auth/forgot-password', { email }),

  // Profile
  profile: () => get('/users/profile'),
  updateProfile: data => put('/users/profile', data),

  // Offers
  catalog: filters => get('/offers', filters),
  offer: key => get('/offers/' + id(key)),
  nearby: params => get('/shops/nearby', params),

  // Shops
  myShop: () => get('/shops/my-shop'),
  saveShop: (data, exists) =>
    exists
      ? put('/shops/my-shop', data)
      : post('/shops/register', data),

  // Merchant offers
  merchantOffers: () => get('/offers/merchant/my-offers'),
  saveOffer: (data, key) =>
    key
      ? put('/offers/' + id(key), data)
      : post('/offers', data),
  deleteOffer: key => request('delete', '/offers/' + id(key)),

  // Reservations
  reserve: data => post('/reservations', data),
  myReservations: () => get('/reservations/my-reservations'),
  merchantReservations: () => get('/reservations/merchant'),
  cancel: key => put('/reservations/' + id(key) + '/cancel'),
  reservationStatus: (key, status) =>
    put('/reservations/' + id(key) + '/status', { status }),
  qr: key => get('/reservations/' + id(key) + '/qr'),
  checkQr: token => post('/reservations/check-qr', { token }),
  verifyQr: token => post('/reservations/verify-qr', { token }),

  // Payments - DHMAD Sandbox
  paymentConfig: () => get('/payments/config'),
  // returnUrl: this site, so DHMAD brings the student back where the session
  // is stored (localhost or the Cloudflare tunnel). Checked by the backend.
  initiatePayment: reservationId =>
    post('/payments/initiate', { reservationId, returnUrl: window.location.origin + '/' }),
  payment: key => get('/payments/' + id(key)),
  myPayments: () => get('/payments/my-payments'),

  // DHMAD Sandbox verification
  verifyPayment: key =>
    post('/payments/' + id(key) + '/verify'),

  // Mock payment confirmation
  confirmPayment: key =>
    post('/payments/' + id(key) + '/confirm-mock'),

  // Dashboard
  dashboard: role => get('/dashboard/' + id(role)),

  // In-app notifications (existing endpoints, current user only)
  notifications: () => get('/notifications'),
  readNotification: key => put('/notifications/' + id(key) + '/read'),

  // Admin users
  users: () => get('/users'),
  user: key => get('/users/' + id(key)),
  userStatus: (key, status) =>
    put('/users/' + id(key) + '/status', { status }),

  // Admin shops
  shops: status => get('/shops', { status }),
  shopReview: (key, decision) =>
    put('/shops/' + id(key) + '/' + decision),

  // Admin offers
  adminOffers: filters => get('/admin/offers', filters),
  adminOffer: key => get('/admin/offers/' + id(key)),
  moderate: (key, data) =>
    put('/admin/offers/' + id(key) + '/moderation', data),
}

// Backend business messages (kept in English for the mobile app) shown in French.
const translations = {
  'Current password is incorrect.': 'Le mot de passe actuel est incorrect.',
  'Password is too weak.': 'Ce mot de passe est trop faible. Choisissez-en un plus long et plus varié.',
  'Password must contain at least 8 characters.': 'Le mot de passe doit contenir au moins 8 caractères.',
  'New password must be different from the current password.': 'Le nouveau mot de passe doit être différent de l’actuel.',
  'Current and new passwords are required.': 'Remplissez tous les champs.',
  'Invalid email format.': 'Adresse e-mail invalide (exemple : nom@domaine.tn).',
  'Session expired. Please log in again.': 'Votre session a expiré. Connectez-vous à nouveau.',
  'Invalid QR Code.': 'QR Code invalide.',
  'Invalid or expired QR Code.': 'QR Code invalide ou expiré.',
  'QR Code has already been used.': 'QR Code déjà utilisé.',
  'Reservation has already been picked up.': 'Réservation déjà récupérée.',
  'Reservation is not paid.': 'Paiement non confirmé : le retrait ne peut pas être validé.',
  'Reservation not found.': 'Réservation introuvable.',
  'Only confirmed reservations can be completed.': 'Cette réservation ne peut pas être retirée.',
  'You are not allowed to verify this reservation.': 'Ce QR Code concerne la réservation d’un autre commerce.',
  'You are not allowed to access this reservation.': 'Cette réservation ne vous appartient pas.',
  'Reservation must be paid before generating QR Code.': 'Le QR Code sera disponible après la confirmation du paiement.',
  'QR Code cannot be generated for this reservation.': 'Le QR Code n’est plus disponible pour cette réservation.',
  'This reservation has already been paid.': 'Cette réservation est déjà payée.',
  'This reservation is not eligible for payment.': 'Cette réservation ne peut plus être payée.',
  'A payment is already in progress for this reservation.': 'Un paiement est déjà en cours pour cette réservation.',
}

const errors = {
  400: 'Vérifiez les informations saisies.',
  401: 'Identifiants invalides ou session expirée.',
  403: 'Votre compte ne peut pas effectuer cette action.',
  404: 'Cette ressource est introuvable.',
  409: 'La ressource a changé. Actualisez avant de continuer.',
}

export function errorMessage(error, writing = false) {
  const status = error.response?.status

  if (!status) {
    if (writing) {
      return 'Résultat incertain. Actualisez les données et vérifiez le résultat avant de réessayer.'
    }

    return 'Impossible de joindre le serveur. Vérifiez votre connexion puis réessayez.'
  }

  // 503: a service is temporarily unavailable and the server says why.
  if (status === 503 && typeof error.response?.data?.message === 'string') {
    return error.response.data.message
  }

  if (status >= 500) {
    return writing
      ? 'Le serveur a rencontré une erreur. Vérifiez le résultat avant de réessayer.'
      : 'Le serveur a rencontré une erreur. Réessayez dans un instant.'
  }

  // A refused login is never an expired session: say exactly what to check.
  if (status === 401 && error.config?.url === '/api/auth/login') {
    return 'E-mail ou mot de passe incorrect. Vérifiez la saisie (majuscules, chiffres, espaces) puis réessayez.'
  }

  if (status === 429) {
    return error.response?.data?.message || 'Trop de tentatives. Réessayez dans quelques minutes.'
  }

  const details = error.response?.data?.message

  if (typeof details === 'string' && translations[details]) {
    return translations[details]
  }

  return [
    errors[status],
    typeof details === 'string' && details,
  ].filter(Boolean).join(' ') || 'Cette action a échoué.'
}
