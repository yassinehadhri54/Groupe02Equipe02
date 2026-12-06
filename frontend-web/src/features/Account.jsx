import { useState } from 'react'
import { api, tokenKey } from '../services/api'
import { useAction } from '../hooks/useResource'
import { Card, Failure } from '../components/shared'
import { Field, PasswordField, Spinner } from '../components/fields'
import { emailPattern, minPassword } from '../components/format'

// Passwords live only in this component's state while typing: they are sent
// to the backend (which forwards them to Firebase) and then cleared. Never
// stored in localStorage, never logged.

// No answer from the server: nothing was confirmed, say so plainly.
const offline = 'Impossible de joindre le serveur. Vérifiez votre connexion puis réessayez.'
async function reachable(task, onOffline) {
  try { return await task() } catch (error) {
    if (!error?.response) return onOffline(offline)
    throw error
  }
}

const emptyPasswords = { currentPassword: '', newPassword: '', confirmPassword: '' }

function passwordChangeErrors(values) {
  const errors = {}
  if (!values.currentPassword) errors.currentPassword = 'Indiquez votre mot de passe actuel.'
  if (!values.newPassword) errors.newPassword = 'Indiquez un nouveau mot de passe.'
  else if (values.newPassword.length < minPassword) errors.newPassword = `Au moins ${minPassword} caractères.`
  else if (values.currentPassword && values.newPassword === values.currentPassword)
    errors.newPassword = 'Le nouveau mot de passe doit être différent de l’actuel.'
  if (!values.confirmPassword) errors.confirmPassword = 'Confirmez le nouveau mot de passe.'
  else if (values.confirmPassword !== values.newPassword) errors.confirmPassword = 'Les mots de passe ne correspondent pas.'
  return errors
}

// "Sécurité" card of the profile: change the password of the signed-in user.
export function ChangePassword() {
  const action = useAction()
  const [values, setValues] = useState(emptyPasswords)
  const [touched, setTouched] = useState({})
  const [done, setDone] = useState(false)
  const [failure, setFailure] = useState(null)
  const errors = passwordChangeErrors(values)
  const field = key => ({
    name: key, value: values[key], disabled: action.pending,
    error: touched[key] ? errors[key] : undefined, valid: touched[key] && !errors[key],
    onChange: event => { setDone(false); setValues(current => ({ ...current, [key]: event.target.value })) },
    onBlur: () => setTouched(current => ({ ...current, [key]: true })),
  })

  return <Card className="cs-security">
    <h3>Sécurité</h3>
    <p className="cs-muted">Modifiez le mot de passe de votre compte. Vous resterez connecté sur ce navigateur ;
      les autres appareils devront se reconnecter.</p>
    <form className="cs-auth-form" noValidate onSubmit={event => {
      event.preventDefault()
      if (action.pending) return
      setTouched({ currentPassword: true, newPassword: true, confirmPassword: true })
      if (Object.keys(errors).length) return
      const { currentPassword, newPassword } = values
      setFailure(null)
      void action.run(() => reachable(async () => {
        const { tokens } = await api.changePassword({ currentPassword, newPassword })
        if (!tokens?.idToken) throw Object.assign(new Error('missing token'), { response: { status: 500 } })
        // Firebase closed the older sessions: keep this one with the new token.
        localStorage.setItem(tokenKey, tokens.idToken)
        setValues(emptyPasswords)
        setTouched({})
        setDone(true)
      }, setFailure))
    }}>
      <PasswordField label="Mot de passe actuel" autoComplete="current-password" {...field('currentPassword')} />
      <PasswordField label="Nouveau mot de passe" autoComplete="new-password"
        hint={`Au moins ${minPassword} caractères, différent de l’actuel.`} {...field('newPassword')} />
      <PasswordField label="Confirmer le nouveau mot de passe" autoComplete="new-password" {...field('confirmPassword')} />
      <Failure message={failure || action.error} />
      {done && <p className="cs-success" role="status">Mot de passe modifié. Vous êtes toujours connecté.</p>}
      <div className="cs-actions">
        <button className="cs-primary" disabled={action.pending} aria-busy={action.pending || undefined}>
          {action.pending && <Spinner />}{action.pending ? 'Enregistrement…' : 'Enregistrer les modifications'}
        </button>
      </div>
    </form>
  </Card>
}

// Same answer whether an account exists for the address or not.
const resetAnswer = 'Si un compte CampusSave existe pour cette adresse, un lien de réinitialisation vient d’être envoyé. '
  + 'Vérifiez votre boîte de réception (et les courriers indésirables).'

export function ForgotPassword({ initialEmail = '', onBack }) {
  const action = useAction()
  const [email, setEmail] = useState(initialEmail)
  const [touched, setTouched] = useState(false)
  const [sentTo, setSentTo] = useState(null)
  const [failure, setFailure] = useState(null)
  const value = email.trim()
  const error = !value ? 'Indiquez votre adresse e-mail.'
    : !emailPattern.test(value) ? 'Adresse e-mail invalide (exemple : nom@domaine.tn).' : null
  // A second click for the same address does not send another e-mail.
  const alreadySent = sentTo !== null && sentTo === value

  return <>
    <p className="cs-dialog-intro">Entrez votre adresse e-mail pour recevoir un lien de réinitialisation.</p>
    <form className="cs-auth-form" noValidate onSubmit={event => {
      event.preventDefault()
      if (action.pending || alreadySent) return
      setTouched(true)
      if (error) return
      setFailure(null)
      void action.run(() => reachable(async () => {
        await api.forgotPassword(value)
        setSentTo(value)
      }, setFailure))
    }}>
      <Field label="Adresse e-mail" type="email" name="email" autoComplete="email" inputMode="email"
        placeholder="nom@domaine.tn" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        value={email} disabled={action.pending} error={touched ? error : undefined} valid={touched && !error}
        onChange={event => setEmail(event.target.value)} onBlur={() => setTouched(true)} />
      {alreadySent && <p className="cs-success" role="status">{resetAnswer}</p>}
      <Failure message={failure || action.error} />
      <div className="cs-actions cs-auth-actions">
        <button className="cs-primary" disabled={action.pending || alreadySent} aria-busy={action.pending || undefined}>
          {action.pending && <Spinner />}{action.pending ? 'Envoi…' : alreadySent ? 'Lien envoyé' : 'Envoyer le lien'}
        </button>
        <button type="button" className="cs-link-btn" disabled={action.pending} onClick={onBack}>Retour à la connexion</button>
      </div>
    </form>
  </>
}
