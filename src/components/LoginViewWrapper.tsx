import { LoginView } from './LoginView.js'
import { resolveLoginViewProps, type LoginViewWrapperProps } from './loginViewProps.js'

export { resolveLoginViewProps, type ResolvedLoginViewProps } from './loginViewProps.js'

/**
 * Server component wrapper for LoginView.
 *
 * Reads login configuration from `payload.config.custom.betterAuth.login` and
 * resolves each `'auto'` option against the Better Auth instance's resolved
 * context (server-side), passing concrete booleans to the client LoginView.
 *
 * This replaces the old client-side `OPTIONS` endpoint probing: Better Auth
 * answers every `OPTIONS` request with 200 (CORS preflight), so probing could
 * never determine whether a method was actually enabled. The resolved server-side
 * context is authoritative — and, unlike `auth.options`, it accounts for whatever
 * the configured plugins contributed during their `init()`.
 */
export async function LoginViewWrapper({ initPageResult }: LoginViewWrapperProps) {
  const { payload } = initPageResult.req
  return <LoginView {...(await resolveLoginViewProps(payload))} />
}

export default LoginViewWrapper
