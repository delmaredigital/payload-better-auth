import { AuthCard } from './AuthCard.js'
import { color, font, radius, space } from '../theme.js'

export function AccessDeniedScreen({ onSignOut, newAccount = false }: {
  onSignOut: () => void
  /** The person has just signed up, so nothing went wrong: they only have to wait. */
  newAccount?: boolean
}) {
  return (
    <AuthCard center>
        <h1
          style={{
            color: newAccount ? color.text : color.danger,
            fontSize: font.h3,
            fontWeight: 600,
            margin: `0 0 ${space()} 0`,
          }}
        >
          {newAccount ? 'Account Created' : 'Access Denied'}
        </h1>
        <p
          style={{
            color: color.text,
            opacity: 0.8,
            marginBottom: space(1.5),
            fontSize: font.small,
          }}
        >
          {newAccount
            ? 'An administrator has to give you access before you can use the admin panel.'
            : "Your account can't use the admin panel. Ask an administrator if you need access."}
        </p>
        <button
          type="button"
          onClick={onSignOut}
          style={{
            padding: `${space(0.75)} ${space(1.5)}`,
            background: color.surfaceRaised[150],
            border: 'none',
            borderRadius: radius.small,
            color: color.text,
            fontSize: font.base,
            cursor: 'pointer',
          }}
        >
          {newAccount ? 'Back to login' : 'Sign out and try again'}
        </button>
    </AuthCard>
  )
}
