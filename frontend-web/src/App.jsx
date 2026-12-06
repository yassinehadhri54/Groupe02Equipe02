import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api, errorMessage, tokenKey } from './services/api'
import { useAction } from './hooks/useResource'
import { Dialog, Failure } from './components/shared'
import { Field, PasswordField, Spinner } from './components/fields'
import Icon from './components/Icon'
import { CountBadge, NotificationCenter, NotificationsPage } from './components/Notifications'
import { useNotifications } from './hooks/useNotifications'
import { emailPattern, label, minPassword } from './components/format'
import { ForgotPassword } from './features/Account'
import { Catalog, Profile, StudentReservations } from './features/Student'
import { PaymentReturn } from './features/PaymentFlow'
import { pendingPayment } from './services/pendingPayment'
import Merchant from './features/Merchant'
import Admin from './features/Admin'
import Dashboard from './features/Dashboard'
import './App.css'
import './CampusSave.css'

const Radar = lazy(() => import('./features/Radar'))
const menus = {
  // Campus Radar is for signed-in students only.
  public: [['home', 'Accueil'], ['catalog', 'Nos offres']],
  student: [['home', 'Accueil'], ['catalog', 'Nos offres'], ['radar', 'Campus Radar'], ['bookings', 'Mes réservations'],
    ['dashboard', 'Impact'], ['points', 'EcoPoints'], ['notifications', 'Notifications'], ['profile', 'Mon profil']],
  merchant: [['dashboard', 'Tableau de bord'], ['shop', 'Mon commerce'], ['offers', 'Mes offres'],
    ['bookings', 'Réservations'], ['pickup', 'Vérifier un retrait'], ['notifications', 'Notifications']],
  admin: [['dashboard', 'Tableau de bord'], ['users', 'Utilisateurs'], ['shops', 'Commerces'], ['offers', 'Modération des offres'],
    ['notifications', 'Notifications']],
}
const initials = name => String(name ?? '').trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
const defaultPage = role => ['merchant', 'admin'].includes(role) ? 'dashboard' : 'home'
const validUser = user => user && (user.role === 'merchant' && ['pending', 'rejected'].includes(user.status) ||
  ['student', 'merchant', 'admin'].includes(user.role) && user.status === 'active')

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('campussave_theme') === 'dark' ? 'dark' : 'light')
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(() => Boolean(localStorage.getItem(tokenKey)))
  const [checkError, setCheckError] = useState(null)
  const [notice, setNotice] = useState('')
  const [auth, setAuth] = useState(null)
  const [page, setPage] = useState(() => location.hash.slice(1))
  const [shopId, setShopId] = useState(null)
  const generation = useRef(0)
  const logoutAction = useAction()
  const focus = useRef(null)
  const role = user?.role ?? 'public'
  const menu = menus[role]
  const active = menu.some(([value]) => value === page) ? page : defaultPage(role)
  const pendingMerchant = role === 'merchant' && user.status !== 'active'
  // Each signed-in user sees their own notifications (backend filters by user).
  const notifications = useNotifications(Boolean(user) && !pendingMerchant)
  // Payment made at DHMAD and not checked yet (student back from DHMAD).
  const [paymentReturn, setPaymentReturn] = useState(null)
  // Reservation to open in "Mes réservations".
  const [focusReservation, setFocusReservation] = useState(null)

  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    if (!menuOpen) return
    const onKey = event => { if (event.key === 'Escape') setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  function navigate(next, shop = null) {
    setMenuOpen(false)
    setShopId(shop)
    setPage(next)
    if (location.hash !== '#' + next) history.pushState(null, '', '#' + next)
    window.scrollTo({ top: 0 })
    focus.current?.focus({ preventScroll: true })
  }
  const restore = useCallback(async () => {
    const current = ++generation.current
    const token = localStorage.getItem(tokenKey)
    if (!token) return
    try {
      const { user } = await api.me()
      if (generation.current !== current || localStorage.getItem(tokenKey) !== token) return
      if (!validUser(user)) {
        localStorage.removeItem(tokenKey)
        setUser(null)
        setNotice('Ce compte ne peut pas accéder à CampusSave.')
      } else {
        // The session survives the DHMAD redirect (same site, same token).
        setUser(user)
        if (user.role === 'student') setPaymentReturn(pendingPayment())
      }
    } catch (error) {
      if (generation.current !== current) return
      if ([401, 403, 404].includes(error.response?.status)) {
        localStorage.removeItem(tokenKey)
        setUser(null)
        setNotice(errorMessage(error))
      } else setCheckError(errorMessage(error))
    } finally {
      if (generation.current === current) setChecking(false)
    }
  }, [])
  useEffect(() => {
    let active = true
    function expired() {
      generation.current++
      setChecking(false)
      setCheckError(null)
      setUser(null)
      setNotice('Votre session a expiré. Connectez-vous à nouveau.')
    }
    const invalidate = () => { generation.current++ }
    const updatePage = () => { setPage(location.hash.slice(1)); setShopId(null) }
    // DHMAD may add query parameters to the return address: the payment is
    // checked with the backend instead, so they are removed from the address.
    if (location.search && pendingPayment()) history.replaceState(null, '', location.pathname + location.hash)
    window.addEventListener('campussave:expired', expired)
    window.addEventListener('hashchange', updatePage)
    queueMicrotask(() => { if (active) void restore() })
    return () => {
      active = false
      invalidate()
      window.removeEventListener('campussave:expired', expired)
      window.removeEventListener('hashchange', updatePage)
    }
  }, [restore])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('campussave_theme', theme)
  }, [theme])
  function refreshSession() {
    setChecking(true)
    setCheckError(null)
    void restore()
  }
  function signedIn(user) {
    setNotice('')
    setCheckError(null)
    setUser(user)
    setAuth(null)
    navigate(defaultPage(user.role))
    if (user.role === 'student') setPaymentReturn(pendingPayment())
  }
  function viewReservation(reservationId) {
    setPaymentReturn(null)
    setFocusReservation(reservationId ?? null)
    navigate('bookings')
  }
  // Page related to a notification (types emitted by the backend).
  function openNotification(item) {
    const reservationId = item.data?.reservationId
    if (role === 'student' && reservationId) return viewReservation(reservationId)
    if (role === 'merchant' && String(item.type).startsWith('reservation_')) return navigate('bookings')
    if (role === 'admin' && item.type === 'new_user') return navigate('users')
    navigate('notifications')
  }
  function logout() {
    void logoutAction.run(async () => {
      try { await api.logout() } catch {
        setNotice('Session fermée sur ce navigateur. La révocation des autres sessions reste à vérifier.')
      } finally {
        generation.current++
        localStorage.removeItem(tokenKey)
        localStorage.removeItem('campussave_user')
        setUser(null)
        navigate('home')
      }
    })
  }
  const themeLabel = theme === 'dark' ? 'Activer le mode jour' : 'Activer le mode nuit'
  const openLogin = () => setAuth('login')
  const backoffice = role === 'merchant' || role === 'admin'
  return <div className={'app' + (backoffice ? ' is-backoffice' : '')}>
    <a className="cs-skip" href="#contenu" onClick={event => { event.preventDefault(); focus.current?.focus() }}>Aller au contenu</a>
    <header className={'navbar cs-navbar' + (menuOpen ? ' is-open' : '')}>
      <button type="button" className="cs-menu-toggle" aria-expanded={menuOpen} aria-controls="cs-nav"
        aria-label={menuOpen ? 'Fermer le menu' : 'Ouvrir le menu'} onClick={() => setMenuOpen(open => !open)}>
        <Icon name={menuOpen ? 'close' : 'menu'} size={22} />
      </button>
      <a href={'#' + defaultPage(role)} className="logo" onClick={event => { event.preventDefault(); navigate(defaultPage(role)) }}>
        Campus<span>Save</span></a>
      <nav id="cs-nav" className="cs-nav" aria-label="Navigation principale">
        {menu.filter(([key]) => !pendingMerchant || key === 'shop').map(([key, title]) =>
          <a key={key} href={'#' + key} aria-current={active === key ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate(key) }}>
            <Icon name={key} />{title}
            {key === 'notifications' && <CountBadge count={notifications.unread} />}</a>)}
      </nav>
      <div className="nav-buttons">
        <button className="cs-theme" onClick={() => setTheme(value => value === 'light' ? 'dark' : 'light')}
          title={themeLabel} aria-label={themeLabel}><span key={theme} aria-hidden="true">{theme === 'dark' ? '☾' : '☀'}</span></button>
        {user ? <>
          {!pendingMerchant && <NotificationCenter state={notifications} onSelect={openNotification}
            onSeeAll={() => navigate('notifications')} />}
          <span className="cs-user">
            <span className="cs-avatar" aria-hidden="true">{initials(user.fullName)}</span>
            <span className="user-welcome">{user.fullName} · {label(role)}</span>
          </span>
          <button className="login-btn cs-logout" disabled={logoutAction.pending} onClick={logout}>
            <Icon name="logout" size={18} /><span>Déconnexion</span></button>
        </> : <>
          <button className="login-btn" onClick={openLogin} disabled={checking}>Connexion</button>
          <button className="signup-btn" onClick={() => setAuth('register')} disabled={checking}>Inscription</button>
        </>}
      </div>
    </header>
    <main id="contenu" ref={focus} tabIndex="-1">
      {notice && <p className="cs-notice" role="status">{notice}</p>}
      {checking ? <div className="cs-shell cs-loading" role="status">Vérification de la session…</div> :
        checkError ? <div className="cs-shell"><Failure message={checkError} /><button onClick={refreshSession}>Réessayer</button>
          <button onClick={openLogin}>Se reconnecter</button></div> :
        <>
          {active === 'home' && <Landing navigate={navigate} student={role === 'student'} />}
          {['home', 'catalog'].includes(active) && <Catalog key={shopId ?? 'catalog'} user={user} login={openLogin}
            shopId={shopId} onReserved={() => setNotice('Réservation enregistrée. Retrouvez-la dans Mes réservations.')} />}
          {active === 'radar' && <div className="cs-shell"><Suspense fallback={<p role="status">Chargement de la carte…</p>}>
            <Radar user={user} login={openLogin}
              onReserved={() => setNotice('Réservation enregistrée. Retrouvez-la dans Mes réservations.')} />
          </Suspense></div>}
          {!['home', 'catalog', 'radar'].includes(active) && <div className="cs-shell role-dashboard">
            {active === 'dashboard' && !pendingMerchant && <Dashboard key={role} role={role} />}
            {role === 'student' && active === 'points' && <Dashboard role={role} pointsOnly />}
            {role === 'student' && active === 'bookings' && <StudentReservations key={focusReservation ?? 'list'}
              focusId={focusReservation} onFocusDone={() => setFocusReservation(null)} />}
            {role === 'student' && active === 'profile' && <Profile onSaved={setUser} />}
            {role === 'merchant' && (!['dashboard', 'notifications'].includes(active) || pendingMerchant) && <Merchant page={pendingMerchant ? 'shop' : active} onRefreshSession={refreshSession} awaitingApproval={pendingMerchant} />}
            {active === 'notifications' && !pendingMerchant && <NotificationsPage state={notifications}
              emptyText={role === 'admin' ? 'Les nouvelles inscriptions apparaîtront ici.'
                : role === 'merchant' ? 'Les nouvelles réservations et les paiements apparaîtront ici.'
                  : 'Vos paiements et vos retraits apparaîtront ici.'} />}
            {role === 'admin' && !['dashboard', 'notifications'].includes(active) && <Admin page={active} user={user} />}
          </div>}
        </>}
    </main>
    {auth && <Auth mode={auth} setMode={setAuth} onSignedIn={signedIn} />}
    {role === 'student' && paymentReturn && <PaymentReturn record={paymentReturn}
      onPaid={() => void notifications.reload()}
      onViewReservation={viewReservation}
      onHome={() => { setPaymentReturn(null); navigate('home') }}
      onClose={() => setPaymentReturn(null)} />}
    <footer className="footer"><p>© {new Date().getFullYear()} CampusSave · Chaque repas compte.</p></footer>
  </div>
}

function Landing({ navigate, student }) {
  return <section className="hero" id="accueil">
    <div className="hero-content">
      <span className="hero-tag">🌱 Ensemble contre le gaspillage alimentaire</span>
      <h1>Sauvez des repas,<br /><span>pas votre budget.</span></h1>
      <p>Découvrez des repas délicieux à prix réduits près de votre campus et participez à la lutte contre le gaspillage alimentaire.</p>
      <div className="hero-buttons">
        <button className="primary-btn" onClick={() => navigate('catalog')}>Découvrir les offres →</button>
        {student && <button className="secondary-btn" onClick={() => navigate('bookings')}>Mes réservations</button>}
      </div>
    </div>
    <div className="hero-visual"><div className="food-placeholder">
      <span aria-hidden="true">🥗</span><h3>Bien manger, moins dépenser.</h3><p>Chaque repas compte !</p>
    </div></div>
  </section>
}


function authErrors(values, register) {
  const errors = {}
  if (register && !values.fullName.trim()) errors.fullName = 'Indiquez votre nom complet.'
  if (!values.email.trim()) errors.email = 'Indiquez votre adresse e-mail.'
  else if (!emailPattern.test(values.email.trim())) errors.email = 'Adresse e-mail invalide (exemple : nom@domaine.tn).'
  if (!values.password) errors.password = 'Indiquez votre mot de passe.'
  else if (register && values.password.length < minPassword) errors.password = `Au moins ${minPassword} caractères.`
  if (register) {
    if (!values.confirmPassword) errors.confirmPassword = 'Confirmez votre mot de passe.'
    else if (values.confirmPassword !== values.password) errors.confirmPassword = 'Les mots de passe ne correspondent pas.'
  }
  return errors
}

const emptyAuth = { fullName: '', role: 'student', email: '', password: '', confirmPassword: '' }

function Auth({ mode, setMode, onSignedIn }) {
  const action = useAction()
  const [message, setMessage] = useState(null)
  const [values, setValues] = useState(emptyAuth)
  const [touched, setTouched] = useState({})
  const register = mode === 'register'
  const errors = authErrors(values, register)
  const shown = key => touched[key] ? errors[key] : undefined
  const isValid = key => touched[key] && !errors[key]
  const update = key => event => setValues(current => ({ ...current, [key]: event.target.value }))
  const blur = key => () => setTouched(current => ({ ...current, [key]: true }))
  const switchMode = next => {
    setMessage(null)
    setTouched({})
    // Keep the non-sensitive e-mail, never carry passwords across forms.
    setValues(current => ({ ...emptyAuth, email: current.email }))
    setMode(next)
  }
  const common = key => ({ name: key, value: values[key], onChange: update(key), onBlur: blur(key),
    error: shown(key), valid: isValid(key), disabled: action.pending })
  if (mode === 'forgot') return <Dialog title="Réinitialiser mon mot de passe" onClose={() => setMode(null)}>
    <ForgotPassword initialEmail={values.email} onBack={() => switchMode('login')} />
  </Dialog>
  return <Dialog title={register ? 'Créer un compte' : 'Connexion'} onClose={() => { if (!action.pending) setMode(null) }}>
    <p className="cs-dialog-intro">{register
      ? 'Rejoignez CampusSave et sauvez des repas près de votre campus.'
      : 'Heureux de vous revoir. Connectez-vous pour continuer.'}</p>
    <form key={mode} className="cs-auth-form" noValidate onSubmit={event => {
      event.preventDefault()
      if (action.pending) return
      const keys = register ? ['fullName', 'email', 'password', 'confirmPassword'] : ['email', 'password']
      setTouched(Object.fromEntries(keys.map(key => [key, true])))
      if (keys.some(key => errors[key])) return
      // The confirmation is checked here only: the backend contract receives a single password.
      const fields = register
        ? { fullName: values.fullName.trim(), role: values.role, email: values.email.trim(), password: values.password }
        : { email: values.email.trim(), password: values.password }
      void action.run(async () => {
        if (register) {
          await api.register(fields)
          switchMode('login')
          setMessage({ ok: true, text: fields.role === 'merchant'
            ? 'Compte créé. Connectez-vous pour enregistrer votre commerce.'
            : 'Compte créé. Vous pouvez maintenant vous connecter.' })
          return
        }
        const { tokens } = await api.login(fields)
        if (!tokens?.idToken) throw new Error()
        localStorage.setItem(tokenKey, tokens.idToken)
        localStorage.removeItem('campussave_user')
        try {
          const { user } = await api.me()
          if (!validUser(user)) {
            setMessage({ text: 'Ce compte ne peut pas accéder à CampusSave.', ok: false })
            localStorage.removeItem(tokenKey)
            return
          }
          onSignedIn(user)
        } catch (error) {
          localStorage.removeItem(tokenKey)
          throw error
        }
      })
    }}>
      {message && (message.ok
        ? <p className="cs-success" role="status">{message.text}</p>
        : <Failure message={message.text} />)}
      {register && <>
        <Field label="Nom complet" autoComplete="name" placeholder="Ex. : Amira Ben Salah" {...common('fullName')} />
        <div className="cs-field">
          <label htmlFor="auth-role">Type de compte</label>
          <select id="auth-role" name="role" value={values.role} onChange={update('role')} disabled={action.pending}>
            <option value="student">Étudiant</option><option value="merchant">Commerçant</option>
          </select>
        </div>
      </>}
      <Field label="E-mail" type="email" autoComplete="email" inputMode="email" placeholder="nom@domaine.tn"
        autoCapitalize="none" autoCorrect="off" spellCheck={false}
        {...common('email')} />
      <PasswordField label="Mot de passe" autoComplete={register ? 'new-password' : 'current-password'}
        placeholder={register ? `${minPassword} caractères minimum` : 'Votre mot de passe'}
        hint={register ? `Au moins ${minPassword} caractères.` : undefined} {...common('password')} />
      {!register && <p className="cs-forgot"><button type="button" className="cs-link-btn" disabled={action.pending}
        onClick={() => switchMode('forgot')}>Mot de passe oublié ?</button></p>}
      {register && <PasswordField label="Confirmer le mot de passe" autoComplete="new-password"
        placeholder="Saisissez-le à nouveau" {...common('confirmPassword')} />}
      <Failure message={action.error} />
      <div className="cs-actions cs-auth-actions">
        <button className="cs-primary" disabled={action.pending} aria-busy={action.pending || undefined}>
          {action.pending && <Spinner />}
          {register ? (action.pending ? 'Création du compte…' : 'Créer mon compte')
            : (action.pending ? 'Connexion…' : 'Se connecter')}
        </button>
        <button type="button" className="cs-link-btn" disabled={action.pending}
          onClick={() => switchMode(register ? 'login' : 'register')}>
          {register ? 'J’ai déjà un compte' : 'Créer un compte'}
        </button>
      </div>
    </form>
  </Dialog>
}
