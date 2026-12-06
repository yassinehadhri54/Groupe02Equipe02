import { useId, useState } from 'react'

// Labelled input with an inline error message and valid / invalid states.
export function Field({ label, error, valid, hint, children, id: givenId, ...input }) {
  const generated = useId()
  const id = givenId ?? generated
  const messageId = id + '-message'
  const describedBy = error || hint ? messageId : undefined
  const state = error ? ' is-invalid' : valid ? ' is-valid' : ''
  return <div className={'cs-field' + state}>
    <label htmlFor={id}>{label}</label>
    <div className="cs-input-wrap">
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />
      {children}
    </div>
    {error ? <p id={messageId} className="cs-field-error">{error}</p>
      : hint ? <p id={messageId} className="cs-field-hint">{hint}</p> : null}
  </div>
}

// Password input with a real toggle button: the value is never cleared and the layout never moves.
export function PasswordField(props) {
  const [visible, setVisible] = useState(false)
  const toggleLabel = visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'
  // Shown as text, phone keyboards would capitalize or "correct" the password:
  // turn that off so what is sent is exactly what was typed.
  return <Field autoCapitalize="none" autoCorrect="off" spellCheck={false} {...props}
    type={visible ? 'text' : 'password'}>
    <button type="button" className="cs-eye" aria-label={toggleLabel} title={toggleLabel} aria-pressed={visible}
      disabled={props.disabled} onClick={() => setVisible(value => !value)}>
      {visible ? <EyeOpen /> : <EyeClosed />}
    </button>
  </Field>
}

function EyeOpen() {
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
  </svg>
}
function EyeClosed() {
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17.7 17.7 0 0 1-3.2 4.1M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
  </svg>
}

export function Spinner() {
  return <span className="cs-spinner" aria-hidden="true" />
}
