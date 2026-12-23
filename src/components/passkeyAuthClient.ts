import { useRef } from 'react'
import { createAuthClient } from 'better-auth/react'
import { twoFactorClient, magicLinkClient, emailOTPClient } from 'better-auth/client/plugins'
import { passkeyClient } from '@better-auth/passkey/client'
import type { LoginViewProps } from './LoginView.base.js'
import { useAuthClientBaseURL } from './useAuthMountPath.js'

// baseURL targets the mount (routes.api + authBasePath) instead of Better
// Auth's `/api/auth` default. It's undefined during SSR (no window); the ref
// re-initializes on the hydration render, where it's set.
//
// Kept as a named factory so the ref infers this exact plugin-laden client
// type. Better Auth 1.7's `hydrateSession(session)` puts the session — and so
// the plugin-augmented user shape — in parameter position, which makes the
// client type invariant: a client built with plugins no longer assigns to the
// bare `ReturnType<typeof createAuthClient>`.
function createPasskeyAuthClient(baseURL: string | undefined) {
  return createAuthClient({
    ...(baseURL ? { baseURL } : {}),
    plugins: [twoFactorClient(), magicLinkClient(), emailOTPClient(), passkeyClient()],
  })
}

/** The auth client of PasskeyLoginView: LoginView's own, plus the passkey plugin. */
export function usePasskeyAuthClient(authBasePath?: string): LoginViewProps['authClient'] {
  const authBaseURL = useAuthClientBaseURL(authBasePath)
  const clientRef = useRef<ReturnType<typeof createPasskeyAuthClient> | null>(null)
  if (!clientRef.current) {
    clientRef.current = createPasskeyAuthClient(authBaseURL)
  }
  return clientRef.current
}
