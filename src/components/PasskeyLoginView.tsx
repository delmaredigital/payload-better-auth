'use client'

import { LoginView } from './LoginView.js'
import type { ResolvedLoginViewProps } from './loginViewProps.js'
import { usePasskeyAuthClient } from './passkeyAuthClient.js'

/**
 * Client wrapper that builds an auth client WITH the passkey plugin and injects
 * it into LoginView.
 *
 * That client (passkeyAuthClient.ts) statically imports `@better-auth/passkey/client`,
 * so this is the opt-in home for that optional peer: only consumers who point their admin login
 * at the passkey wrapper pull passkey into their bundle (and they have the peer
 * installed). The default LoginView / LoginViewWrapper stay passkey-free, so
 * consumers who don't use passkey never hit a missing-module build error.
 */
export function PasskeyLoginView(props: ResolvedLoginViewProps) {
  return <LoginView {...props} authClient={usePasskeyAuthClient(props.authBasePath)} />
}

export default PasskeyLoginView
