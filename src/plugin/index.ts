/**
 * Payload Plugins for Better Auth
 *
 * @packageDocumentation
 */

import type {
  Condition,
  Plugin,
  AuthStrategy,
  AuthStrategyFunctionArgs,
  BasePayload,
  Endpoint,
  PayloadHandler,
  PayloadRequest,
  Config,
} from 'payload'
import type { betterAuth, BetterAuthOptions } from 'better-auth'
import { APIError as BetterAuthError, getEndpoints } from 'better-auth/api'
import { checkApiKeyOrigin } from './apiKeyOrigin.js'
import { collectionSlug } from '../utils/collectionSlug.js'
import { detectAuthConfig } from '../utils/detectAuthConfig.js'
import {
  detectEnabledPlugins,
  type EnabledPluginsResult,
} from '../utils/detectEnabledPlugins.js'
import type { ApiKeyPermissionsConfig } from '../types/apiKey.js'
import { getRoleField, hasAllRoles, hasAnyRole, normalizeRoles } from '../utils/access.js'
import { getExistingFieldNames } from '../adapter/collections.js'
import { leaveRecordsToUser } from '../adapter/deleteUser.js'
import { payloadMajor, refuseAnotherPayload, warnAboutOpenRules } from './startupChecks.js'
import { isApiKeyRequest, unknownScopes } from '../utils/apiKeyRequest.js'
import { credentialFields } from '../utils/credential.js'
import { banFields, isAnyBanned, isBanned, peopleBehind, withoutBannedSession } from '../utils/ban.js'
import { isPersonsKey, ownerOfKey } from '../utils/keyOwner.js'

export type Auth = ReturnType<typeof betterAuth>
// PayloadWithAuth from types
import type { PayloadWithAuth } from '../types/betterAuth.js'
export type { PayloadWithAuth } from '../types/betterAuth.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CreateAuthFunction = (payload: BasePayload) => any

export type BetterAuthPluginAdminOptions = {
  /** Disable auto-injection of logout button */
  disableLogoutButton?: boolean
  /** Disable auto-injection of BeforeLogin redirect */
  disableBeforeLogin?: boolean
  /** Disable auto-injection of login view */
  disableLoginView?: boolean
  /** Login page customization */
  login?: {
    /** Custom title for login page */
    title?: string
    /** Path to redirect after successful login. Default: '/admin' */
    afterLoginPath?: string
    /**
     * Required role(s) for admin access.
     * - string: Single role required (default: 'admin')
     * - string[]: Multiple roles (behavior depends on requireAllRoles)
     * - null: Disable role checking
     */
    requiredRole?: string | string[] | null
    /**
     * When requiredRole is an array, require ALL roles (true) or ANY role (false).
     * Default: false (any matching role grants access)
     */
    requireAllRoles?: boolean
    /**
     * Enable passkey (WebAuthn) sign-in option.
     * - true: Always show passkey button
     * - false: Never show passkey button
     * - 'auto': Auto-detect if passkey plugin is available (default for LoginView)
     * Default: false (for backwards compatibility)
     */
    enablePasskey?: boolean | 'auto'
    /**
     * Enable user registration (sign up) option.
     * - true: Always show "Create account" link
     * - false: Never show registration option
     * - 'auto': Auto-detect if sign-up endpoint is available
     * Default: 'auto' - LoginView automatically detects if Better Auth has signup enabled
     */
    enableSignUp?: boolean | 'auto'
    /**
     * Default role to assign to new users during registration.
     * Only used when enableSignUp is enabled.
     * Default: 'user'
     */
    defaultSignUpRole?: string
    /**
     * Enable forgot password option.
     * - true: Always show "Forgot password?" link
     * - false: Never show forgot password option
     * - 'auto': Auto-detect if password reset endpoint is available
     * Default: 'auto' - LoginView automatically detects if Better Auth has password reset enabled
     */
    enableForgotPassword?: boolean | 'auto'
    /**
     * Custom URL for password reset page. If provided, users will be redirected here
     * instead of showing the inline password reset form.
     */
    resetPasswordUrl?: string
    /**
     * Enable email + password sign-in.
     * - true: Always show the password field
     * - false: Hide the password field (passwordless-only)
     * - 'auto': Auto-detect via the /sign-in/email endpoint
     * Default: 'auto' - LoginView hides the password field when the email/password
     * strategy is disabled in Better Auth.
     */
    enablePassword?: boolean | 'auto'
    /**
     * Enable magic-link sign-in ("email me a link").
     * - true: Always show the magic-link option
     * - false: Never show it
     * - 'auto': Auto-detect via the /sign-in/magic-link endpoint
     * Default: 'auto' - requires the Better Auth magicLink() plugin.
     */
    enableMagicLink?: boolean | 'auto'
    /**
     * Enable email-OTP sign-in ("email me a code").
     * - true: Always show the email-OTP option
     * - false: Never show it
     * - 'auto': Auto-detect via the /email-otp/send-verification-otp endpoint
     * Default: 'auto' - requires the Better Auth emailOTP() plugin.
     */
    enableEmailOtp?: boolean | 'auto'
    /**
     * Offer "use a backup code" on the login form's two-factor step.
     * - 'auto': available iff the twoFactor plugin is detected.
     * Default: 'auto'.
     */
    enableTwoFactorBackupCode?: boolean | 'auto'
    /**
     * Offer "email me a code" on the login form's two-factor step.
     * - 'auto': available iff the twoFactor plugin is configured with
     *   `otpOptions.sendOTP`.
     * Default: 'auto'.
     */
    enableTwoFactorEmailOtp?: boolean | 'auto'
    /**
     * Where the emailed magic link returns after verification.
     * Default: afterLoginPath
     */
    magicLinkCallbackURL?: string
    /**
     * Enable social / OAuth provider sign-in buttons on the admin login.
     * - false (default): no social buttons.
     * - true: a button for every provider configured in Better Auth's `socialProviders`.
     * - string[]: only these provider ids (intersected with what's configured).
     *
     * Opt-in by design: `socialProviders` is global Better Auth config (often meant for your
     * public app), and surfacing it on the admin login lets anyone create a (non-admin) user
     * row. See the docs note on Better Auth's `disableImplicitSignUp`. There is no 'auto'.
     */
    enableSocial?: boolean | string[]
    /**
     * Where a successful social sign-in returns. Default: the admin login page itself, so the
     * built-in session check + role gate run (a non-admin lands on Access Denied, not /admin).
     * Override only to bypass that round-trip. Errors always return to the login page.
     */
    socialCallbackURL?: string
  }
  /** Path to custom logout button component (import map format) */
  logoutButtonComponent?: string
  /** Path to custom BeforeLogin component (import map format) */
  beforeLoginComponent?: string
  /** Path to custom login view component (import map format) */
  loginViewComponent?: string

  /**
   * Enable management UI for security features (2FA, API keys).
   * Management views are auto-injected based on which Better Auth plugins are enabled.
   * @default true
   */
  enableManagementUI?: boolean
  /**
   * Better Auth options - used to detect which plugins are enabled.
   * Required for management UI to auto-detect enabled features.
   */
  betterAuthOptions?: Partial<BetterAuthOptions>
  /** Custom paths for management views */
  managementPaths?: {
    /** Two-factor management view path. Default: '/security/two-factor' */
    twoFactor?: string
    /** API keys management view path. Default: '/security/api-keys' */
    apiKeys?: string
    /** Passkeys management view path. Default: '/security/passkeys' */
    passkeys?: string
  }
  /**
   * API key permissions configuration.
   * Controls which permissions are available when creating API keys.
   * When not provided, permissions are auto-generated from Payload collections.
   */
  apiKey?: ApiKeyPermissionsConfig
}

export type BetterAuthPluginOptions = {
  /**
   * Function that creates the Better Auth instance.
   * Called during Payload's onInit lifecycle.
   */
  createAuth: CreateAuthFunction

  /**
   * Base path for auth API endpoints (registered via Payload endpoints).
   * Payload serves them under `routes.api`, so the full mount is
   * `${routes.api}${authBasePath}` (default: `/api/auth`).
   *
   * Better Auth's own `basePath` must match that full mount — its router 404s
   * anything outside it. With the defaults they agree; if you change
   * `routes.api` (or this option), pass `basePath: '<routes.api><authBasePath>'`
   * to `betterAuth()` in your `createAuth`. The plugin verifies this at init
   * and logs the exact value to set when they diverge.
   * @default '/auth'
   */
  authBasePath?: string

  /**
   * Auto-register auth API endpoints via Payload's endpoint system.
   * Set to false if you need custom route-level handling (rare).
   * This route restricts API-key requests, checks who can manage keys and enforces user bans.
   * Mounting payload.betterAuth.handler yourself bypasses these route checks.
   * @default true
   */
  autoRegisterEndpoints?: boolean

  /**
   * Auto-inject admin components when disableLocalStrategy is detected.
   * @default true
   */
  autoInjectAdminComponents?: boolean

  /**
   * Admin UI customization options.
   */
  admin?: BetterAuthPluginAdminOptions
}

// Track auth instance for HMR
let authInstance: Auth | null = null

// Store API key permissions config for access by management views
let apiKeyPermissionsConfig: ApiKeyPermissionsConfig | undefined = undefined

/**
 * Get the stored API key permissions config.
 * Used by the ApiKeysView server component to generate permission definitions.
 *
 * Prefer the config attached to the given Payload instance (correct under
 * multiple plugin instances in one process); falls back to the module-level
 * value for backward compatibility when no payload is provided.
 */
export function getApiKeyPermissionsConfig(
  payload?: unknown
): ApiKeyPermissionsConfig | undefined {
  const scoped = (payload as { __betterAuthApiKeyConfig?: ApiKeyPermissionsConfig } | undefined)
    ?.__betterAuthApiKeyConfig
  return scoped ?? apiKeyPermissionsConfig
}

// Type for auth api methods we need
type AuthApi = {
  getSession: (options: {
    headers: Headers
    query?: { disableRefresh?: boolean; disableCookieCache?: boolean }
  }) => Promise<{
    user?: { id: string } | null
    session?: Record<string, unknown> | null
  } | null>
  createApiKey?: (options: {
    body: {
      name?: string
      expiresIn?: number
      userId: string
      configId?: string
      organizationId?: string
      prefix?: string
      metadata?: Record<string, unknown>
      permissions?: Record<string, string[]>
    }
  }) => Promise<{
    key: string
    id: string
    name: string | null
    userId: string
    expiresAt: Date | null
    createdAt: Date
    metadata: Record<string, unknown> | null
  }>
  verifyApiKey?: (options: {
    body: {
      key: string
      permissions?: Record<string, string[]>
    }
  }) => Promise<{
    valid: boolean
    key?: {
      id: string
      userId: string
      metadata?: Record<string, unknown> | string | null
      permissions?: Record<string, string[]> | null
    } | null
    error?: string
  }>
}

/** A refusal of our own. `message` and `code` are what Better Auth's client reads, `error` is what we sent before. */
function refuse(status: number, message: string, code?: string): Response {
  return Response.json({ message, ...(code && { code }), error: message }, { status })
}

/**
 * Handle API key creation server-side.
 * Passes permissions directly from the client to Better Auth's server API.
 *
 * When `organizationId` is provided in the body, it is validated against the
 * user's memberships and stored in the API key's metadata. This allows the
 * `betterAuthStrategy` to resolve organization context for API key requests.
 */
async function handleApiKeyCreate(
  authApi: AuthApi,
  userId: string,
  body: Record<string, unknown>,
  payload: BasePayload
): Promise<Response> {
  try {
    // If organizationId is provided, validate that the user is a member
    const organizationId = body.organizationId as string | number | undefined
    if (organizationId) {
      try {
        const memberships = await payload.find({
          collection: collectionSlug(payload.config, 'member'),
          overrideAccess: true,
          where: {
            and: [
              { user: { equals: userId } },
              { organization: { equals: organizationId } },
            ],
          },
          limit: 1,
          depth: 0,
        })
        if (memberships.docs.length === 0) {
          return refuse(403, 'You are not a member of this organization')
        }
      } catch {
        // Members collection might not exist — allow creation without org binding
      }
    }

    // Permissions come directly from the client in BA's native format
    const permissions = body.permissions as Record<string, string[]> | undefined

    // Merge organizationId into metadata if provided
    const existingMetadata = body.metadata as Record<string, unknown> | undefined
    const metadata = organizationId
      ? { ...(existingMetadata || {}), organizationId }
      : existingMetadata

    const createOptions = {
      body: {
        name: body.name as string | undefined,
        userId,
        configId: body.configId as string | undefined,
        // For a configuration whose keys belong to organizations.
        organizationId: organizationId ? String(organizationId) : undefined,
        expiresIn: body.expiresIn as number | undefined,
        prefix: body.prefix as string | undefined,
        permissions: permissions && Object.keys(permissions).length > 0 ? permissions : undefined,
        metadata: metadata && Object.keys(metadata).length > 0 ? metadata : undefined,
      },
    }

    // Call Better Auth's server-side API
    if (typeof authApi.createApiKey !== 'function') {
      return refuse(400, 'API key plugin not enabled')
    }

    const result = await authApi.createApiKey(createOptions)
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('[better-auth] API key creation error:', error)
    // Better Auth's own refusals, such as a name that is too long, are written for whoever asked. Any other
    // error stays in the log above: a database's message holds the query and its values.
    const { name, statusCode, message, body: details } = (error ?? {}) as { name?: string; statusCode?: number; message?: string; body?: { code?: string } }
    if (name === 'APIError' && statusCode && message) return refuse(statusCode, message, details?.code)
    return refuse(500, 'The API key could not be created. Please try again.')
  }
}

// Payload appends req.responseHeaders last. A session check must not overwrite the endpoint's cookies.
async function keepEndpointCookies(req: PayloadRequest, response: Response, auth: PayloadWithAuth['betterAuth']) {
  const pending = req.responseHeaders
  if (!pending?.has('set-cookie') || !response.headers.has('set-cookie')) return

  let chunkBase = (name: string) => name
  try {
    const { authCookies, options, createAuthCookie } = await auth.$context
    const exact = new Set(Object.values(authCookies).map((cookie) => cookie.name))
    for (const key of Object.keys(options?.advanced?.cookies ?? {})) exact.add(createAuthCookie(key).name)
    const chunked = new Set([authCookies.sessionData.name, authCookies.accountData.name])
    chunkBase = (name) => {
      if (exact.has(name)) return name
      const base = name.replace(/\.(?:0|[1-9]\d*)$/, '')
      return chunked.has(base) ? base : name
    }
  } catch {
    // Without the resolved cookie names, only exact matches are safe to replace.
  }

  const cookieName = (line: string) => chunkBase(line.split('=', 1)[0].trim())
  const names = new Set(response.headers.getSetCookie().map(cookieName))
  const headers = new Headers(pending)
  headers.delete('set-cookie')
  for (const cookie of pending.getSetCookie()) {
    if (!names.has(cookieName(cookie))) headers.append('set-cookie', cookie)
  }
  req.responseHeaders = headers
}

function apiKeyRolePolicy(admin?: BetterAuthPluginAdminOptions) {
  return {
    apiKeyRole: admin?.apiKey?.requiredRole ?? admin?.login?.requiredRole ?? 'admin',
    apiKeyRequireAllRoles: admin?.apiKey?.requiredRole == null && admin?.login?.requireAllRoles === true &&
      Array.isArray(admin.login.requiredRole) && admin.login.requiredRole.length > 0,
  }
}

// A customSession response may hide the token. Read the built-in session using only the
// site's cookie and bearer authentication, so API-key hooks cannot spend a use or supply the proof.
function readSignIn(context: Awaited<Auth['$context']>, headers: Headers, query: { disableCookieCache: boolean; disableRefresh: boolean }) {
  const options = { ...context.options, hooks: undefined, plugins: context.options.plugins?.filter(p => p.id === 'bearer') }
  return getEndpoints({ ...context, options }, {}).api.getSession({ headers, query })
}

/**
 * Creates the auth endpoint handler that proxies requests to Better Auth.
 */
function createAuthEndpointHandler(policy: ReturnType<typeof apiKeyRolePolicy>): PayloadHandler {
  const matchesRole = policy.apiKeyRequireAllRoles ? hasAllRoles : hasAnyRole
  return async (req) => {
    const payloadWithAuth = req.payload as PayloadWithAuth
    const auth = payloadWithAuth.betterAuth

    if (!auth) {
      return refuse(500, 'Better Auth not initialized')
    }

    try {
      // Construct the full URL for Better Auth
      // PayloadRequest provides these properties
      // Prefer the configured Better Auth baseURL origin over client-supplied
      // headers. A spoofed `x-forwarded-proto`/`host` could otherwise influence
      // the URL Better Auth signs/validates against — affecting cookie
      // secure/domain decisions and OAuth callback/reset-link origins. Fall back
      // to headers only when no baseURL is configured (e.g. local dev).
      let protocol = req.headers.get('x-forwarded-proto') || 'http'
      let host = req.headers.get('host') || 'localhost'
      const baseUrlOption = (auth.options as { baseURL?: unknown } | undefined)?.baseURL
      const baseUrlStr =
        typeof baseUrlOption === 'string'
          ? baseUrlOption
          : (baseUrlOption as { fallback?: string } | undefined)?.fallback
      if (baseUrlStr) {
        try {
          const u = new URL(baseUrlStr)
          protocol = u.protocol.replace(/:$/, '')
          host = u.host
        } catch {
          // Malformed baseURL — keep the header-derived values.
        }
      }
      let pathname = (req as unknown as { pathname?: string }).pathname || ''
      if (!pathname) {
        // Fall back to parsing the path from the full URL when Payload didn't
        // populate `pathname` directly.
        const rawUrl = (req as unknown as { url?: string }).url
        if (rawUrl) {
          try {
            pathname = new URL(rawUrl, `${protocol}://${host}`).pathname
          } catch {
            // leave pathname empty; handled by the fail-closed guard below
          }
        }
      }
      // Fail closed on an unresolvable path. Proceeding with an empty pathname
      // would build `new URL('', base)` (the base origin — a wrong route) AND
      // make every `endsWith('/api-key/…')` guard below evaluate false, silently
      // disabling the api-key authorization gate while still forwarding to
      // auth.handler.
      if (!pathname || pathname === '/') {
        return refuse(400, 'Bad request: could not resolve request path')
      }
      const search =
        (req as unknown as { search?: string }).search ||
        (req as unknown as { url?: string }).url?.split('?')[1] ||
        ''

      const url = new URL(pathname, `${protocol}://${host}`)
      if (search) {
        url.search = search.startsWith('?') ? search : `?${search}`
      }

      // Get request body for non-GET methods
      let body: string | undefined
      let parsedBody: Record<string, unknown> | undefined
      if (req.method && !['GET', 'HEAD'].includes(req.method)) {
        try {
          // Try to get body from request
          if (typeof (req as unknown as { text?: () => Promise<string> }).text === 'function') {
            body = await (req as unknown as { text: () => Promise<string> }).text()
            if (body) {
              try {
                parsedBody = JSON.parse(body)
              } catch {
                // Not JSON, that's okay
              }
            }
          } else if ((req as unknown as { data?: unknown }).data) {
            parsedBody = (req as unknown as { data: Record<string, unknown> }).data
            body = JSON.stringify(parsedBody)
          }
        } catch {
          // Body might already be consumed, try data property
          if ((req as unknown as { data?: unknown }).data) {
            parsedBody = (req as unknown as { data: Record<string, unknown> }).data
            body = JSON.stringify(parsedBody)
          }
        }
      }

      // Better Auth can be told to accept a trailing slash (`advanced.skipTrailingSlashes`).
      const route = pathname.replace(/\/+$/, '')

      // To Better Auth an API key is a full session of its owner, on every endpoint:
      // it could list and revoke sessions, add a passkey, or trade itself for a token
      // or a cookie that no longer looks like a key. A key opens what its permissions
      // say, and none of them name these endpoints, so it only gets to ask who it is.
      const basePath = ((auth.options as { basePath?: string } | undefined)?.basePath ?? '/api/auth').replace(/\/+$/, '')
      const authPath = route.startsWith(`${basePath}/`) ? route.slice(basePath.length) : route
      const readsSession = req.method === 'GET' && authPath === '/get-session'
      const viaApiKey = await isApiKeyRequest(auth, {
        headers: req.headers,
        path: authPath,
        request: new Request(url.toString(), { method: req.method || 'GET', headers: req.headers, body }),
        body: parsedBody,
        query: Object.fromEntries(url.searchParams),
      })
      if (viaApiKey && !readsSession) {
        return refuse(403, 'Forbidden: API keys cannot be used here. Sign in instead.')
      }

      // The request Better Auth gets. A key counts its uses, so it is not asked about twice.
      const headers = viaApiKey || authPath === '/sign-out' ? req.headers : await withoutBannedSession(req.payload, auth, req.headers)
      const request = new Request(url.toString(), {
        method: req.method || 'GET',
        headers,
        body,
      })

      const isApiKeyCreate = req.method === 'POST' && route.endsWith('/api-key/create')
      if (isApiKeyCreate && parsedBody) {
        // The server API used to attach permissions does not run the router's middleware.
        try {
          const checked = await checkApiKeyOrigin(auth, request)
          if (checked.status !== 204) return checked
        } catch (error) {
          if (error instanceof BetterAuthError) return Response.json(error.body, { status: error.statusCode })
          throw error
        }
      }

      // Guard API key mutation and list endpoints — require admin role
      const isApiKeyMutation =
        req.method === 'POST' &&
        (route.endsWith('/api-key/create') ||
          route.endsWith('/api-key/update') ||
          route.endsWith('/api-key/delete'))

      const isApiKeyList =
        req.method === 'GET' && route.endsWith('/api-key/list')

      if (isApiKeyMutation || isApiKeyList) {
        // Authorization check only. The Response the client gets comes from Better
        // Auth's handler below (which does its own session refresh, with cookies
        // that reach the client) — a Set-Cookie attached here would be dropped, so
        // don't let this read extend the session row.
        const query = { disableCookieCache: true, disableRefresh: true }
        const session = await (auth.api as unknown as AuthApi).getSession({ headers, query })
        if (!session?.user?.id) {
          return refuse(401, 'Unauthorized')
        }

        // Key-backed sessions look like sign-ins, but their token has no sign-in session in the store.
        // Reading the store also works with secondary storage and never consumes another key use.
        if (viaApiKey !== undefined) {
          const token = session.session?.token
          const context = await auth.$context
          const stored = typeof token === 'string'
            ? await context.internalAdapter.findSession(token)
            : await readSignIn(context, headers, query)
          if (!stored || String(stored.user.id) !== String(session.user.id) ||
              (session.session?.id != null && String(stored.session.id) !== String(session.session.id))) {
            return refuse(403, 'Forbidden: API keys cannot be used here. Sign in instead.')
          }
        }

        // Find the auth collection slug from Payload's config
        const authSlug = req.payload.config.custom?.betterAuth?.collectionSlugs?.user ??
          req.payload.config.collections.find(
            (c) => typeof c.auth === 'object' || c.auth === true
          )?.slug ?? collectionSlug(req.payload.config, 'user')

        const user = (await req.payload.findByID({
          collection: authSlug,
          id: session.user.id,
          depth: 0,
          overrideAccess: true,
        })) as Record<string, unknown> | null

        // Read roles from the property configured on betterAuthCollections().
        const roleField = getRoleField(req.payload.config)
        if (!matchesRole(user, normalizeRoles(policy.apiKeyRole), roleField)) {
          return refuse(403, 'Forbidden: insufficient permissions to manage API keys')
        }
        if (isApiKeyCreate && parsedBody) {
          return handleApiKeyCreate(auth.api as unknown as AuthApi, session.user.id, parsedBody, req.payload)
        }
      }

      const response = await auth.handler(request)

      if (viaApiKey && response.ok) {
        const session = (await response.clone().json().catch(() => null)) as Parameters<typeof peopleBehind>[0]
        if ((await isAnyBanned(req.payload, auth, peopleBehind(session))) || !(await isPersonsKey(auth, session))) return Response.json(null)
      }
      await keepEndpointCookies(req, response, auth)
      return response
    } catch (error) {
      console.error('[better-auth] Endpoint handler error:', error)
      return refuse(500, 'Internal server error')
    }
  }
}

/**
 * Generates Payload endpoints for Better Auth.
 */
function generateAuthEndpoints(basePath: string, policy: ReturnType<typeof apiKeyRolePolicy>): Endpoint[] {
  const handler = createAuthEndpointHandler(policy)
  const methods = ['get', 'post', 'patch', 'put', 'delete'] as const

  return methods.map((method) => ({
    path: `${basePath}/:path*`,
    method,
    handler,
  }))
}

const PACKAGE = '@delmaredigital/payload-better-auth'

/**
 * Where the plugin's own components load from. Payload 4 has its own entries: the
 * admin template lives in another package there, and Next.js is optional.
 */
const forMajor = payloadMajor === 3 ? '' : '/payload-4'

const pairedEntries = new Set(['components', 'components/auth', 'components/twoFactor', 'components/login-passkey', 'rsc', 'rsc/passkey', 'rsc/api-key'])

function componentPath(path: string): string {
  if (!forMajor || !path.startsWith(PACKAGE + '/')) return path
  const [entry] = path.split('#', 1)
  return pairedEntries.has(entry.slice(PACKAGE.length + 1)) ? entry + forMajor + path.slice(entry.length) : path
}

/**
 * Injects admin components into the Payload config when disableLocalStrategy is detected.
 */
function injectAdminComponents(
  config: Config,
  options: BetterAuthPluginOptions
): Config {
  const authDetection = detectAuthConfig(config)

  // Skip if not using disableLocalStrategy or auto-injection is disabled
  if (
    !authDetection.hasDisableLocalStrategy ||
    options.autoInjectAdminComponents === false
  ) {
    return config
  }

  const adminOptions = options.admin ?? {}
  const existingComponents = config.admin?.components ?? {}

  // Build logout button config
  const logoutButton = adminOptions.disableLogoutButton
    ? (existingComponents.logout as { Button?: string })?.Button
    : componentPath(adminOptions.logoutButtonComponent ?? `${PACKAGE}/components#LogoutButton`)

  // Build beforeLogin config. Payload renders `beforeLogin` inside its OWN
  // login view — which this plugin replaces below unless `disableLoginView` is
  // set. Injecting it alongside the replacement made `beforeLoginComponent` a
  // dead extension point (never rendered, no error), so only inject when
  // Payload's login view actually survives.
  const existingBeforeLogin = existingComponents.beforeLogin ?? []
  const injectBeforeLogin =
    !adminOptions.disableBeforeLogin && adminOptions.disableLoginView === true

  // Dropping a component the consumer explicitly asked for is worth a word —
  // it never rendered, but silence makes that look like a bug in their code.
  if (
    adminOptions.beforeLoginComponent &&
    !adminOptions.disableBeforeLogin &&
    adminOptions.disableLoginView !== true
  ) {
    console.warn(
      '[payload-better-auth] admin.beforeLoginComponent was not injected: Payload renders ' +
      '`beforeLogin` inside its own login view, which this plugin replaces. Set ' +
      '`admin.disableLoginView: true` to keep that view (and the component), or render your ' +
      'content from `admin.login` options on the plugin\'s login view instead.'
    )
  }
  const beforeLogin = injectBeforeLogin
    ? [
        ...(Array.isArray(existingBeforeLogin)
          ? existingBeforeLogin
          : [existingBeforeLogin]),
        componentPath(adminOptions.beforeLoginComponent ?? `${PACKAGE}/components#BeforeLogin`),
      ]
    : existingBeforeLogin

  // Build login view config
  const existingViews =
    (existingComponents.views as Record<string, unknown> | undefined) ?? {}
  const newLoginView = adminOptions.disableLoginView
    ? undefined
    : {
        Component: componentPath(adminOptions.loginViewComponent ?? `${PACKAGE}/rsc#LoginViewWrapper`),
        path: '/login' as const,
      }

  const views = {
    ...existingViews,
    ...(newLoginView ? { login: newLoginView } : {}),
  }

  // Store login config in config.custom for the RSC wrapper to read
  const loginConfig = adminOptions.login ?? {}

  // Note: enabledPlugins will be added by injectManagementComponents
  return {
    ...config,
    custom: {
      ...config.custom,
      betterAuth: {
        ...(config.custom?.betterAuth as Record<string, unknown> | undefined),
        login: loginConfig,
      },
    },
    admin: {
      ...config.admin,
      components: {
        ...existingComponents,
        logout: logoutButton
          ? {
              ...(typeof existingComponents.logout === 'object'
                ? existingComponents.logout
                : {}),
              Button: logoutButton,
            }
          : existingComponents.logout,
        beforeLogin,
        views,
      },
    },
  } as Config
}

const notOnOwnPage: Condition = (data, _siblingData, { user }) => !user || String(data?.id) !== String(user.id)

/**
 * Injects management UI components into the Payload config based on enabled plugins.
 *
 * - 2FA and Passkeys are injected as `ui` fields on the auth collection (per-user settings)
 * - API Keys remain as a sidebar admin view (admin-level feature)
 */
function injectManagementComponents(
  config: Config,
  options: BetterAuthPluginOptions
): Config {
  const adminOptions = options.admin ?? {}

  // Skip if management UI is disabled
  if (adminOptions.enableManagementUI === false) {
    return config
  }

  // Detect which plugins are enabled
  const enabledPlugins = detectEnabledPlugins(adminOptions.betterAuthOptions)

  // Get custom paths or use defaults
  const paths = {
    apiKeys: adminOptions.managementPaths?.apiKeys ?? '/security/api-keys',
  }

  const existingComponents = config.admin?.components ?? {}
  const existingViews =
    (existingComponents.views as Record<string, unknown> | undefined) ?? {}
  const existingAfterNavLinks = existingComponents.afterNavLinks ?? []

  // Build management views — only API Keys stays as a sidebar view
  const managementViews: Record<string, { Component: string; path: string }> = {}

  if (enabledPlugins.hasApiKey) {
    managementViews.securityApiKeys = {
      Component: `${PACKAGE}/rsc/api-key${forMajor}#ApiKeysView`,
      path: paths.apiKeys,
    }
  }

  // Only add nav links if API Keys is enabled
  const afterNavLinks = enabledPlugins.hasApiKey
    ? [
        ...(Array.isArray(existingAfterNavLinks)
          ? existingAfterNavLinks
          : [existingAfterNavLinks]),
        {
          path: `${PACKAGE}/components/management#SecurityNavLinks`,
          clientProps: {
            showApiKeys: enabledPlugins.hasApiKey,
          },
        },
      ]
    : existingAfterNavLinks

  // Inject 2FA and Passkeys as ui fields on the auth collection
  const securityFields: Array<{
    type: 'ui'
    name: string
    label: string
    admin: { components: { Field: string } }
  }> = []

  if (enabledPlugins.hasTwoFactor) {
    securityFields.push({
      type: 'ui',
      name: 'twoFactorManagement',
      label: 'Two-Factor Authentication',
      admin: {
        components: {
          Field: `${PACKAGE}/components${forMajor}#TwoFactorField`,
        },
      },
    })
  }

  if (enabledPlugins.hasPasskey) {
    securityFields.push({
      type: 'ui',
      name: 'passkeysManagement',
      label: 'Passkeys',
      admin: {
        components: {
          Field: `${PACKAGE}/components/passkey#PasskeysField`,
        },
      },
    })
  }

  // Add ui fields to the auth collection
  const collections = (config.collections ?? []).map((collection) => {
    const isAuthCollection =
      collection.auth === true ||
      (typeof collection.auth === 'object' && collection.auth.disableLocalStrategy)

    if (!isAuthCollection || securityFields.length === 0) return collection

    // On their own page the switch above says whether it is on, so the field would say it twice. Payload makes the
    // column of a field with a condition optional, so a required one stays as it is.
    const fields = (collection.fields ?? []).map((field) => {
      const isRepeated = enabledPlugins.hasTwoFactor && 'name' in field && field.name === 'twoFactorEnabled' && !field.admin?.condition && !('required' in field && field.required)
      return isRepeated ? ({ ...field, admin: { ...field.admin, condition: notOnOwnPage } } as typeof field) : field
    })

    const names = getExistingFieldNames(fields)
    return { ...collection, fields: [...fields, ...securityFields.filter(field => !names.has(field.name))] }
  })

  return {
    ...config,
    collections,
    admin: {
      ...config.admin,
      components: {
        ...existingComponents,
        views: {
          ...existingViews,
          ...managementViews,
        },
        afterNavLinks,
      },
    },
  } as Config
}

/**
 * Payload plugin that initializes Better Auth.
 *
 * Better Auth is created in onInit (after Payload is ready) to avoid
 * circular dependency issues. The auth instance is then attached to
 * payload.betterAuth for access throughout the app.
 *
 * Features:
 * - Auto-registers auth API endpoints (configurable)
 * - Auto-injects admin components when disableLocalStrategy is detected
 * - Auto-injects management UI for security features based on enabled plugins
 * - Handles HMR gracefully
 *
 * @example
 * ```ts
 * import { createBetterAuthPlugin } from '@delmaredigital/payload-better-auth/plugin'
 *
 * export default buildConfig({
 *   plugins: [
 *     createBetterAuthPlugin({
 *       createAuth: (payload) => betterAuth({
 *         database: payloadAdapter({ payloadClient: payload, ... }),
 *         // ... other options
 *       }),
 *     }),
 *   ],
 * })
 * ```
 */
export function createBetterAuthPlugin(
  options: BetterAuthPluginOptions
): Plugin {
  const {
    createAuth,
    authBasePath = '/auth',
    autoRegisterEndpoints = true,
    autoInjectAdminComponents = true,
  } = options

  // Store API key permissions config for access by management views
  apiKeyPermissionsConfig = options.admin?.apiKey
  const keyPolicy = apiKeyRolePolicy(options.admin)

  return (siteConfig) => {
    const incomingConfig = refuseAnotherPayload(siteConfig)

    // Inject admin components if enabled
    let config =
      autoInjectAdminComponents
        ? injectAdminComponents(incomingConfig, options)
        : incomingConfig

    // Inject management UI components
    config = injectManagementComponents(config, options)

    // Expose the auth mount segment to components so they can build URLs that
    // respect a non-default `routes.api`: `config.custom` for server components
    // (the RSC login wrappers) and `admin.custom` for client components —
    // root-level `custom` is server-only and never reaches the browser.
    config = {
      ...config,
      custom: {
        ...config.custom,
        betterAuth: {
          ...(config.custom?.betterAuth as Record<string, unknown> | undefined),
          authBasePath,
          // `requirePermission` reads it: whose keys and tokens count.
          ...keyPolicy,
        },
      },
      admin: {
        ...config.admin,
        custom: {
          ...config.admin?.custom,
          betterAuth: {
            ...(config.admin?.custom?.betterAuth as Record<string, unknown> | undefined),
            authBasePath,
          },
        },
      },
    }

    // Generate auth endpoints if enabled
    const authEndpoints = autoRegisterEndpoints
      ? generateAuthEndpoints(authBasePath, keyPolicy)
      : []

    // Merge endpoints
    const existingEndpoints = config.endpoints ?? []

    // Get existing onInit
    const existingOnInit = config.onInit

    return {
      ...config,
      endpoints: [...existingEndpoints, ...authEndpoints],
      onInit: async (payload) => {
        if (existingOnInit) {
          await existingOnInit(payload)
        }

        // Check if already attached (HMR scenario)
        if ('betterAuth' in payload) {
          return
        }

        // Create an auth instance bound to THIS payload. Do NOT reuse a
        // module-level singleton across instances: a second Payload instance
        // (monorepo dev server, multi-tenant, parallel tests) would otherwise be
        // handed the first instance's auth — bound to the wrong DB adapter, so
        // sessions validate against the wrong data store.
        let auth: Auth
        try {
          auth = await createAuth(payload)
        } catch (error) {
          console.error('[better-auth] Failed to create auth:', error)
          throw error
        }
        // Not awaited: a rule that hangs must not keep the site from starting.
        void warnAboutOpenRules(payload, auth).catch(() => {})
        leaveRecordsToUser(payload, auth)
        authInstance = auth // retained only as an HMR/back-compat reference

        if (!autoRegisterEndpoints) {
          const effective = (await auth.$context)?.options ?? auth.options
          const rules = []
          if (detectEnabledPlugins(effective).hasApiKey) rules.push('limit what API keys can do and check who may manage them')
          if (banFields({ options: effective })) rules.push('treat banned people as signed out')
          if (rules.length) console.warn(`[payload-better-auth] With autoRegisterEndpoints: false, a handler you mount yourself skips the Payload route's checks to ${rules.join(' and ')}. Use the Payload route or apply those checks in your handler.`)
        }

        // Warn if nextCookies() plugin is detected — it's incompatible with Payload CMS.
        // Check via betterAuthOptions (if provided) or the auth instance's options.
        const pluginsToCheck =
          options.admin?.betterAuthOptions?.plugins ??
          (auth as unknown as { options?: { plugins?: Array<{ id?: string }> } }).options?.plugins
        if (pluginsToCheck?.some((p: { id?: string }) => p.id === 'next-cookies')) {
          console.warn(
            '\n⚠️  [payload-better-auth] The nextCookies() plugin was detected in your Better Auth config.\n' +
            '   This plugin is INCOMPATIBLE with Payload CMS and will cause infinite form-state\n' +
            '   submissions and input resets in the admin panel.\n\n' +
            '   The nextCookies() plugin is designed for Server Actions, but payload-better-auth\n' +
            '   handles cookie passthrough automatically via its endpoint proxy.\n\n' +
            '   → Remove nextCookies() from your Better Auth plugins to fix this issue.\n' +
            '   → See: https://github.com/delmaredigital/payload-better-auth/issues/15\n'
          )
        }

        // Better Auth's router 404s any request whose pathname doesn't start
        // with its own `basePath` (default '/api/auth'), while this plugin
        // mounts the endpoints at `routes.api` + `authBasePath`. With a
        // non-default `routes.api` the two silently diverge and every auth
        // request dies as a bodyless 404 — so compare them here and name the
        // exact value to set. `basePath` also decides the path Better Auth
        // embeds in emailed links (password reset, magic links), so a mismatch
        // produces dead links even where requests happen to route.
        if (autoRegisterEndpoints) {
          const expectedBasePath = `${payload.config.routes?.api ?? '/api'}${authBasePath}`
          const configuredBasePath =
            (auth as { options?: { basePath?: string } }).options?.basePath ?? '/api/auth'
          const normalize = (p: string) => p.replace(/\/+$/, '') || '/'
          if (normalize(configuredBasePath) !== normalize(expectedBasePath)) {
            console.error(
              '\n❌ [payload-better-auth] Better Auth basePath mismatch — auth requests will 404.\n' +
              `   This plugin serves Better Auth at "${expectedBasePath}/*" (Payload's routes.api +\n` +
              `   the plugin's authBasePath), but Better Auth's basePath resolves to\n` +
              `   "${configuredBasePath}" and its router rejects every request outside that path\n` +
              '   with an empty 404 — the admin login cannot sign in. Emailed links (password\n' +
              '   reset, magic links) are also built from basePath, so they would point at the\n' +
              '   wrong path even when requests get through.\n\n' +
              `   → Fix: pass basePath: '${expectedBasePath}' to betterAuth() inside your createAuth.\n`
            )
          }
        }

        // Attach to payload for global access
        Object.defineProperty(payload, 'betterAuth', {
          value: auth,
          writable: false,
          enumerable: false,
          configurable: false,
        })

        // Store the api-key permissions config on the payload instance (not just
        // the module singleton) so the endpoint guard and management view resolve
        // THIS instance's config rather than the last plugin's to initialize.
        Object.defineProperty(payload, '__betterAuthApiKeyConfig', {
          value: options.admin?.apiKey,
          writable: false,
          enumerable: false,
          configurable: true,
        })
      },
    }
  }
}

export type BetterAuthStrategyOptions = {
  /**
   * The collection slug for users
   * Defaults to the user slug from betterAuthCollections() ('users' on a default site).
   */
  usersCollection?: string
  /**
   * The collection slug for organization members, used to verify current membership
   * before exposing activeOrganizationId and organizationRole on req.user.
   * Defaults to the member slug from betterAuthCollections() ('members' on a default site).
   */
  membersCollection?: string
  /**
   * The collection slug for API keys (used to resolve an API key's scopes and
   * organization metadata directly from the row, without consuming the key's
   * usage quota or rate-limit budget).
   *
   * Note on transport: Better Auth's api-key plugin authenticates keys sent as
   * `x-api-key` by default. `Authorization: Bearer <key>` is only recognised as an
   * API key if the app configures the plugin's `apiKeyHeaders` or
   * `customAPIKeyGetter`; otherwise such a request authenticates as nobody.
   *
   * Defaults to the API-key slug from betterAuthCollections() ('apikeys' on a default site).
   */
  apiKeysCollection?: string
  /**
   * ID type strategy matching your adapter's `adapterConfig.idType`.
   *
   * When `'number'` (default), coerces string IDs in session fields
   * (e.g., `activeOrganizationId`) to numbers before merging onto `req.user`.
   * Better Auth always returns string IDs from `api.getSession()`, but Payload
   * relationship fields expect numbers when using serial IDs.
   *
   * Use 'auto' to follow the initialized Payload database.
   * @default 'number'
   */
  idType?: 'number' | 'text' | 'auto'
}

/**
 * Flatten an API key's stored permissions map into `resource:action` scope strings.
 *
 * Better Auth stores API key permissions as `{ resource: [action, ...] }` (e.g.
 * `{ inquiries: ['write'], invoices: ['read', 'write'] }`). This converts that to a
 * flat list (`['inquiries:write', 'invoices:read', 'invoices:write']`) so it can be
 * attached to `req.user` symmetrically with the JWT/OAuth `scope` claim.
 *
 * Tolerates both the raw JSON-string form (how Payload stores the `permissions` text
 * field, and what reading the row directly returns) and the already-parsed object form.
 * Returns `[]` for absent, empty, or malformed permissions so callers can always treat
 * the result as an array.
 */
export function apiKeyPermissionsToScopes(permissions: unknown): string[] {
  if (!permissions) return []
  let perms: unknown = permissions
  if (typeof perms === 'string') {
    try {
      perms = JSON.parse(perms)
    } catch {
      return []
    }
  }
  if (typeof perms !== 'object' || perms === null || Array.isArray(perms)) return []

  const scopes: string[] = []
  for (const [resource, actions] of Object.entries(perms as Record<string, unknown>)) {
    if (!Array.isArray(actions)) continue
    for (const action of actions) {
      if (typeof action === 'string') scopes.push(`${resource}:${action}`)
    }
  }
  return scopes
}

/**
 * Payload auth strategy that uses Better Auth for authentication.
 *
 * Use this in your Users collection to authenticate via Better Auth sessions.
 *
 * Session fields are automatically merged onto `req.user`, making them available
 * in access control functions. `activeOrganizationId` is only present when the
 * strategy verified a current membership in `membersCollection`.
 *
 * The verified member's role is available as `req.user.organizationRole`.
 * `membersCollection` must match the real members slug or organization context
 * will be absent. Access rules should not treat a cached or stale session as
 * authoritative for membership.
 * `activeTeamId` is passed through only when org membership is verified, but
 * the strategy does not check team membership; access rules that scope by team
 * must verify team membership themselves.
 *
 * @example
 * ```ts
 * import { betterAuthStrategy } from '@delmaredigital/payload-better-auth/plugin'
 *
 * export const Users: CollectionConfig = {
 *   slug: 'users',
 *   auth: {
 *     disableLocalStrategy: true,
 *     strategies: [betterAuthStrategy()],
 *   },
 *   // ...
 * }
 * ```
 *
 * @example Access control with organization data
 * ```ts
 * // In your access control:
 * export const orgReadAccess: Access = ({ req }) => {
 *   // The strategy only exposes this ID after verifying current membership.
 *   if (!req.user?.activeOrganizationId) return false
 *   return {
 *     organization: { equals: req.user.activeOrganizationId }
 *   }
 * }
 * ```
 */
export function betterAuthStrategy(
  options: BetterAuthStrategyOptions = {}
): AuthStrategy {
  const { idType: configuredIdType = 'number' } = options

  return {
    name: 'better-auth',
    authenticate: async ({ payload, headers, canSetHeaders }: AuthStrategyFunctionArgs) => {
      const idType = configuredIdType === 'auto' ? payload.db.defaultIDType : configuredIdType
      const usersCollection = options.usersCollection ?? collectionSlug(payload.config, 'user')
      const membersCollection = options.membersCollection ?? collectionSlug(payload.config, 'member')
      const apiKeysCollection = options.apiKeysCollection ?? collectionSlug(payload.config, 'apikey')
      let responseHeadersResult: { responseHeaders?: Headers } | undefined
      try {
        const payloadWithAuth = payload as PayloadWithAuth
        const auth = payloadWithAuth.betterAuth

        if (!auth) {
          console.error('Better Auth not initialized on payload instance')
          return { user: null }
        }

        const { response: sessionData, headers: sessionHeaders } =
          await auth.api.getSession({
            headers,
            returnHeaders: true,
            query: canSetHeaders ? undefined : { disableRefresh: true },
          })

        if (canSetHeaders) {
          const responseHeaders = new Headers()
          for (const cookie of sessionHeaders?.getSetCookie() ?? []) {
            responseHeaders.append('set-cookie', cookie)
          }
          if (responseHeaders.has('set-cookie')) {
            responseHeadersResult = { responseHeaders }
          }
        }

        if (!sessionData?.user?.id) {
          // No session found — check for OAuth JWT Bearer token
          const authHeader = headers.get('authorization')
          if (authHeader?.startsWith('Bearer ')) {
            const token = authHeader.slice(7)
            // Try OAuth JWT verification via the oauth-provider's verifyAccessToken
            try {
              // Better Auth 1.7 split `verifyAccessToken` into `verifyBearerToken`
              // (raw token, bearer only) and `verifyAccessTokenRequest` (full
              // request, also handles DPoP sender-constrained tokens). We hold a
              // raw token lifted from the Authorization header, and Payload's
              // auth strategy is only handed `headers` — no method/URL — so the
              // bearer form is the one we can satisfy. DPoP-bound tokens are
              // rejected here by design.
              const { verifyBearerToken } = await import('better-auth/oauth2')
              const baseURL = (auth as unknown as { options: { baseURL?: string; basePath?: string } }).options?.baseURL
              const basePath = (auth as unknown as { options: { basePath?: string } }).options?.basePath || '/api/auth'
              if (!baseURL) throw new Error('baseURL not configured')
              // issuer = baseURL + basePath (e.g., https://example.com/api/auth)
              // audience = baseURL (e.g., https://example.com) — the resource server
              // jwks = issuer + /jwks
              const issuer = `${baseURL}${basePath}`
              const jwtPayload = await verifyBearerToken(token, {
                jwksUrl: `${issuer}/jwks`,
                verifyOptions: {
                  issuer,
                  audience: baseURL,
                },
              })

              // A client that signs in for itself gets a token about itself, not about a user.
              if (jwtPayload?.sub && jwtPayload.sub !== jwtPayload.azp) {
                const users = await payload.find({
                  collection: usersCollection,
                  overrideAccess: true,
                  where: { id: { equals: jwtPayload.sub } },
                  limit: 1,
                  depth: 0,
                })

                if (users.docs.length > 0 && !isBanned(auth, users.docs[0])) {
                  // Extract org context and scopes from JWT claims
                  const oauthOrgId = (jwtPayload as Record<string, unknown>).organizationId
                  const oauthScopes = typeof jwtPayload.scope === 'string'
                    ? jwtPayload.scope.split(' ')
                    : Array.isArray(jwtPayload.scope) ? jwtPayload.scope : []

                  // Verify current membership before exposing org context
                  let hasOrgMembership = false
                  let orgRole: string | undefined
                  if (oauthOrgId) {
                    try {
                      const memberships = await payload.find({
                        collection: membersCollection,
                        overrideAccess: true,
                        where: {
                          and: [
                            { user: { equals: jwtPayload.sub } },
                            { organization: { equals: oauthOrgId } },
                          ],
                        },
                        limit: 1,
                        depth: 0,
                      })
                      if (memberships.docs.length > 0) {
                        hasOrgMembership = true
                        orgRole = (memberships.docs[0] as { role?: string }).role
                      }
                    } catch {
                      // Members collection might not exist
                    }
                  }

                  const userDoc = users.docs[0] as Record<string, unknown> & { id: string | number }
                  const oauthUser = {
                    ...userDoc,
                    id: userDoc.id,
                    ...credentialFields({ kind: 'oauthToken', scopes: oauthScopes }),
                    collection: usersCollection,
                    _strategy: 'better-auth' as const,
                    ...(hasOrgMembership ? { activeOrganizationId: oauthOrgId } : {}),
                    ...(hasOrgMembership && orgRole ? { organizationRole: orgRole } : {}),
                  }

                  return { ...(responseHeadersResult ?? {}), user: oauthUser }
                }
              }
            } catch {
              // JWT verification failed — token is not a valid OAuth JWT
              // Per Better Auth docs: "only accept JWT-formatted access tokens for your API"
              // Opaque tokens should be handled via the /oauth2/introspect endpoint if needed
            }
          }

          return { ...(responseHeadersResult ?? {}), user: null }
        }

        const users = await payload.find({
          collection: usersCollection,
          overrideAccess: true,
          where: { id: { equals: sessionData.user.id } },
          limit: 1,
          depth: 0,
        })

        if (users.docs.length === 0) {
          return { ...(responseHeadersResult ?? {}), user: null }
        }

        // An administrator who takes over someone's session must not be banned either.
        const [, impersonatedBy] = peopleBehind(sessionData)
        if (isBanned(auth, users.docs[0]) || (await isAnyBanned(payload, auth, [impersonatedBy]))) {
          return { ...(responseHeadersResult ?? {}), user: null }
        }

        // Extract session fields to merge onto user (e.g., activeOrganizationId from org plugin)
        // Exclude fields that might conflict with user fields
        const {
          id: _sessionId,
          userId: _userId,
          expiresAt: _expiresAt,
          token: _token,
          ...sessionFields
        } = (sessionData.session as Record<string, unknown>) || {}

        // Coerce string IDs in session fields to numbers when using serial IDs.
        // BA's api.getSession() always returns strings, but Payload relationship
        // fields expect numbers for serial IDs.
        if (idType === 'number') {
          for (const [key, value] of Object.entries(sessionFields)) {
            if (typeof value !== 'string') continue
            if (key === 'id' || /(?:Id|_id)$/.test(key)) {
              if (/^\d+$/.test(value)) {
                sessionFields[key] = parseInt(value, 10)
              }
            }
          }
        }

        // Verify current membership before retaining the session's org context
        let organizationRole: string | undefined
        if (sessionFields.activeOrganizationId) {
          try {
            const memberships = await payload.find({
              collection: membersCollection,
              overrideAccess: true,
              where: {
                and: [
                  { user: { equals: sessionData.user.id } },
                  { organization: { equals: sessionFields.activeOrganizationId } },
                ],
              },
              limit: 1,
              depth: 0,
            })
            if (memberships.docs.length > 0) {
              organizationRole = (memberships.docs[0] as { role?: string }).role
            } else {
              delete sessionFields.activeOrganizationId
              delete sessionFields.activeTeamId
            }
          } catch {
            // Failed lookups must not leave unverified session org context
            delete sessionFields.activeOrganizationId
            delete sessionFields.activeTeamId
          }
        }

        // For API-key requests, resolve scopes and organization context by reading the
        // API key row DIRECTLY. The api-key plugin's mock session sets `session.id` to
        // the API key's row id, so we can look it up without calling `verifyApiKey`.
        //
        // This deliberately avoids `verifyApiKey`, which is NOT a read: it consumes the
        // key's usage quota (`remaining`) and a rate-limit slot, and can delete the key
        // on exhaustion/expiry. `getSession()` above already validated the key once; a
        // second consuming call per request would double-count quota and rate limits.
        //
        // `apiKeyScopes` stays `undefined` for non-API-key requests so consumers can
        // distinguish "key with no scopes" ([]) from "not an API key" (undefined).
        //
        // Whether this is an API key request is for Better Auth's api-key plugin to say:
        // it knows which headers or getter the site configured. Without a plugin to ask,
        // the usual headers count when they lead to a key's row.
        const viaApiKey = await isApiKeyRequest(auth, { headers, path: '/get-session' })
        let apiKeyScopes: string[] | undefined = viaApiKey ? unknownScopes() : undefined
        const mayBeApiKey = viaApiKey ?? Boolean(headers.get('x-api-key') || headers.get('authorization'))
        const sessionId = (sessionData.session as Record<string, unknown> | null)?.id
        if (mayBeApiKey && sessionId != null) {
          // The mock-session id is the API key row id. Coerce for serial IDs.
          let apiKeyId: string | number = sessionId as string | number
          if (idType === 'number' && typeof apiKeyId === 'string' && /^\d+$/.test(apiKeyId)) {
            apiKeyId = parseInt(apiKeyId, 10)
          }
          try {
            // Bind the lookup to the authenticated user. The mock-session id and a
            // cookie-session id can collide (separate Payload collections, independent
            // serial sequences), so an attacker could attach `Authorization: Bearer x`
            // to a cookie request to coerce a lookup of an arbitrary key id. Requiring
            // `referenceId === sessionData.user.id` ensures we only ever read a key the
            // session's user owns — for a genuine api-key session this always holds,
            // because Better Auth mints the mock session's user from the key's
            // referenceId. A colliding cookie session belonging to another user simply
            // finds no row.
            const apiKeyRows = await payload.find({
              collection: apiKeysCollection,
              overrideAccess: true,
              where: {
                and: [
                  { id: { equals: apiKeyId } },
                  { referenceId: { equals: sessionData.user.id } },
                ],
              },
              limit: 1,
              depth: 0,
            })
            if (apiKeyRows.docs.length > 0) {
              const apiKeyDoc = apiKeyRows.docs[0] as Record<string, unknown>
              // Better Auth takes a key whose configuration is gone for a person's. It may have
              // been an organization's, with the same id as this person.
              if (viaApiKey && (await ownerOfKey(auth, apiKeyDoc)) !== 'person') return { ...(responseHeadersResult ?? {}), user: null }
              // Scopes: always derive (defaults to [] when the key has no permissions).
              apiKeyScopes = apiKeyPermissionsToScopes(apiKeyDoc.permissions)

              // Org context: only resolve from metadata when not already set by the
              // session (the org plugin sets activeOrganizationId on real sessions).
              if (!sessionFields.activeOrganizationId && apiKeyDoc.metadata) {
                const metadata = typeof apiKeyDoc.metadata === 'string'
                  ? JSON.parse(apiKeyDoc.metadata)
                  : apiKeyDoc.metadata
                if (metadata?.organizationId) {
                  // Coerce to number if using serial IDs
                  let orgId: string | number = metadata.organizationId
                  if (idType === 'number' && typeof orgId === 'string' && /^\d+$/.test(orgId)) {
                    orgId = parseInt(orgId, 10)
                  }
                  // Verify the user is actually a member of this org
                  try {
                    const memberships = await payload.find({
                      collection: membersCollection,
                      overrideAccess: true,
                      where: {
                        and: [
                          { user: { equals: sessionData.user.id } },
                          { organization: { equals: orgId } },
                        ],
                      },
                      limit: 1,
                      depth: 0,
                    })
                    if (memberships.docs.length > 0) {
                      sessionFields.activeOrganizationId = orgId
                      organizationRole = (memberships.docs[0] as { role?: string }).role
                    }
                  } catch {
                    // Members collection might not exist, continue without org context
                  }
                }
              }
            }
          } catch {
            // The API keys collection might not exist, or have another slug than
            // `apiKeysCollection` — continue without org context. A key keeps the empty
            // scopes from above, so it never passes for its owner's session.
          }
        }

        return {
          ...(responseHeadersResult ?? {}),
          user: {
            ...users.docs[0],
            ...sessionFields, // Merge session fields (activeOrganizationId, etc.)
            ...(organizationRole && { organizationRole }), // Add org role if found
            // API-key scopes, mirroring oauthScopes on the JWT path. `[]` for a key with
            // no permissions; absent entirely for non-API-key requests.
            ...credentialFields(apiKeyScopes ? { kind: 'apiKey', scopes: apiKeyScopes } : { kind: 'session' }),
            collection: usersCollection,
            _strategy: 'better-auth',
          },
        }
      } catch (error) {
        console.error('Better Auth strategy error:', error)
        return { ...(responseHeadersResult ?? {}), user: null }
      }
    },
  }
}

/**
 * Reset the auth instance (useful for testing)
 */
export function resetAuthInstance(): void {
  authInstance = null
}
