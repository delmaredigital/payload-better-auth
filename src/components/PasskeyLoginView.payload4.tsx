'use client'

import { LoginView } from './LoginView.payload4.js'
import type { ResolvedLoginViewProps } from './loginViewProps.js'
import { usePasskeyAuthClient } from './passkeyAuthClient.js'

/** PasskeyLoginView for Payload 4, in any framework it runs on. See PasskeyLoginView.tsx. */
export function PasskeyLoginView(props: ResolvedLoginViewProps) {
  return <LoginView {...props} authClient={usePasskeyAuthClient(props.authBasePath)} />
}

export default PasskeyLoginView
