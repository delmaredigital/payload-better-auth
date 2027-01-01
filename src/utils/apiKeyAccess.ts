/**
 * API Key Permission Enforcement Utilities
 *
 * Thin wrappers around Better Auth's verifyApiKey() for use in
 * Payload access control. Uses BA's native permission format.
 *
 * @example
 * ```ts
 * import { requirePermission, allowSessionOrPermission } from '@delmaredigital/payload-better-auth'
 *
 * export const Posts: CollectionConfig = {
 *   slug: 'posts',
 *   access: {
 *     read: requirePermission('posts', 'read'),
 *     create: requirePermission('posts', 'write'),
 *     update: requirePermission('posts', 'write'),
 *     delete: requirePermission('posts', 'write'),
 *   },
 * }
 * ```
 */

import type { Access, PayloadRequest } from 'payload'
import type { PayloadWithAuth } from '../types/betterAuth.js'
import { getRoleField, hasAllRoles, hasAnyRole, normalizeRoles } from './access.js'
import { isSessionUser, scopesOf, scopeSatisfies } from './credential.js'
import { isBanned } from './ban.js'
import { personOfKey } from './keyOwner.js'
import { scopesAreUnknown } from './apiKeyRequest.js'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type ApiKeyPermissionConfig = {
  /**
   * Allow access if user is authenticated (non-API key session).
   * Useful for allowing both API keys and regular sessions.
   * @default false
   */
  allowAuthenticatedUsers?: boolean
  /**
   * Also accept keys and OAuth access tokens of people who may not manage API keys
   * themselves, such as keys your server makes for customers. An OAuth token has the
   * scopes its owner agreed to, so this lets them give any app this permission.
   * @default false
   */
  allowAnyOwner?: boolean
  /**
   * Custom function to extract API key from request.
   * By default, extracts from Authorization: Bearer <key> header.
   */
  extractApiKey?: (req: PayloadRequest) => string | null
}

/** A single permission check: resource + action */
export type PermissionCheck = {
  resource: string
  action: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract API key from request headers.
 *
 * Reads both headers a key may arrive on:
 *   - `x-api-key: <api-key>` — what Better Auth's api-key plugin accepts by default
 *   - `Authorization: Bearer <api-key>` (or a bare `Authorization` value) — only
 *     authenticated by Better Auth if the app configured the plugin's
 *     `apiKeyHeaders` / `customAPIKeyGetter`; with a default configuration such a
 *     request reaches access control with `req.user === null`
 *
 * The `x-api-key` case is security-critical: the strategy (plugin/index.ts)
 * mints `req.user` for keys sent via `x-api-key`, so if this helper only read
 * `Authorization`, a key sent via `x-api-key` would yield `apiKey === null`
 * while `req.user` was set — and any `allowAuthenticatedUsers` guard would
 * treat a scoped (or zero-scope) key as a full session, bypassing scope
 * enforcement entirely.
 */
export function extractApiKeyFromRequest(req: PayloadRequest): string | null {
  const apiKeyHeader = req.headers?.get('x-api-key')
  if (apiKeyHeader) return apiKeyHeader.trim()

  const authHeader = req.headers?.get('authorization')
  if (!authHeader) return null

  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }

  return authHeader.trim()
}

/** Minimal typed view of the api-key plugin endpoint we call. */
type VerifiedKey = {
  id?: unknown
  configId?: string | null
  permissions?: Record<string, string[]> | null
  referenceId?: unknown
}
interface VerifyApiKeyResult {
  valid: boolean
  key?: VerifiedKey | null
}
interface ApiKeyApi {
  verifyApiKey(args: {
    body: { key: string; permissions?: Record<string, string[]> }
  }): Promise<VerifyApiKeyResult>
}

/**
 * Verify a key ONCE per request and cache the result on `req`. `verifyApiKey` is
 * not a read — it consumes the key's usage quota and a rate-limit slot and can
 * delete the key — so calling it per-permission (requireAll/Any) would burn
 * quota multiple times per request. Only used on the fallback path below.
 */
async function getVerifiedKey(
  req: PayloadRequest,
  apiKey: string
): Promise<VerifiedKey | null> {
  const auth = (req.payload as PayloadWithAuth).betterAuth
  if (!auth) return null
  const holder = req as unknown as {
    __baVerifiedKeys?: Map<string, VerifiedKey | null>
  }
  const cache = (holder.__baVerifiedKeys ??= new Map())
  if (cache.has(apiKey)) return cache.get(apiKey) ?? null
  let value: VerifiedKey | null = null
  try {
    const result = await (auth.api as unknown as ApiKeyApi).verifyApiKey({ body: { key: apiKey } })
    value = result.valid === true ? (result.key ?? null) : null
  } catch {
    value = null
  }
  cache.set(apiKey, value)
  return value
}

/**
 * Better Auth found the key where the default extractor doesn't look: another header, or
 * a `customAPIKeyGetter`. An `extractApiKey` of the site's own has the last word.
 */
function keyFoundElsewhere(req: PayloadRequest, extractApiKey: ApiKeyPermissionConfig['extractApiKey']): boolean {
  return extractApiKey === extractApiKeyFromRequest && scopesOf(req.user, 'apiKey') !== undefined
}

/** The key's scopes, when the auth strategy found them. */
function resolvedScopes(req: PayloadRequest): string[] | undefined {
  const scopes = scopesOf(req.user, 'apiKey')
  return scopes && !scopesAreUnknown(scopes) ? scopes : undefined
}

/**
 * Has this person the role that manages API keys? A rule made for keys must not give
 * someone more through a key or token than they may do themselves: anyone may consent to
 * a token, and a key stays when its owner loses the role.
 */
function managesKeys({ payload }: PayloadRequest, user: object | null): boolean {
  const { custom } = payload?.config ?? {}
  const policy = custom?.betterAuth
  const matchesRole = policy?.apiKeyRequireAllRoles ? hasAllRoles : hasAnyRole
  return matchesRole(user, normalizeRoles(policy?.apiKeyRole ?? 'admin'), { roleField: getRoleField(payload?.config), allowTokens: true })
}

let warned = false

/** 0.15 let these keys in, so say once why they stopped. */
function warnAboutOwner(): void {
  if (warned) return
  warned = true
  console.warn(
    '[payload-better-auth] requirePermission(), or a helper like it, refused an API key that has the permission, because ' +
    "its owner doesn't have the role that manages API keys. If keys of such people, for example customers, should work there, " +
    'pass `allowAnyOwner: true` or use allowSessionOrPermission(). This is shown once.'
  )
}

/**
 * May whoever owns this request's key or token still use it here? The auth strategy has
 * turned away banned people already. It doesn't see a key when Better Auth makes no
 * sessions for keys, so the owner is looked up then. Organizations always may.
 */
async function ownerMay(req: PayloadRequest, apiKey: string | null, anyone: boolean): Promise<boolean> {
  if (!isSessionUser(req.user) && req.user && (scopesOf(req.user, 'oauthToken') || resolvedScopes(req))) {
    const may = anyone || managesKeys(req, req.user)
    if (!may && !scopesOf(req.user, 'oauthToken')) warnAboutOwner()
    return may
  }
  const key = apiKey ? await getVerifiedKey(req, apiKey) : null
  if (!key) return false
  const { betterAuth } = req.payload as PayloadWithAuth
  const person = await personOfKey(req.payload, betterAuth, key)
  if (person === undefined) return true
  if (person === null || isBanned(betterAuth, person)) return false
  const may = anyone || managesKeys(req, person)
  if (!may) warnAboutOwner()
  return may
}

type Has = (resource: string, action: string) => Promise<boolean>

/** The rule behind every permission helper: which requests have scopes to look at, and whose. */
function permissionRule(
  { allowAuthenticatedUsers = false, allowAnyOwner = false, extractApiKey = extractApiKeyFromRequest }: ApiKeyPermissionConfig,
  isEnough: (has: Has) => Promise<boolean>
): Access {
  return async ({ req }) => {
    const anyone = allowAuthenticatedUsers || allowAnyOwner
    const tokenScopes = scopesOf(req.user, 'oauthToken')
    if (tokenScopes) {
      return (await ownerMay(req, null, anyone)) &&
        isEnough(async (resource, action) => scopeSatisfies(tokenScopes, resource, action))
    }

    const apiKey = extractApiKey(req)
    if (allowAuthenticatedUsers && !apiKey && isSessionUser(req.user)) return true
    if (!apiKey && !keyFoundElsewhere(req, extractApiKey)) return false
    return (await isEnough((resource, action) => verifyKeyPermission(req, apiKey, resource, action))) &&
      ownerMay(req, apiKey, anyone)
  }
}

/**
 * Check whether an API key grants a permission.
 *
 * Fast path: the auth strategy already validated the key and resolved its scopes
 * onto `req.user.apiKeyScopes` via a single side-effect-free row read. Prefer
 * that — it avoids re-calling the quota-consuming `verifyApiKey` (once per
 * permission checked). Fallback (no strategy, or it couldn't read the key's row):
 * verify once via Better Auth and match locally, including legacy CRUD-format keys.
 */
async function verifyKeyPermission(
  req: PayloadRequest,
  apiKey: string | null,
  resource: string,
  action: string
): Promise<boolean> {
  const scopes = resolvedScopes(req)
  if (scopes) return scopeSatisfies(scopes, resource, action)
  if (!apiKey) return false

  const key = await getVerifiedKey(req, apiKey)
  const actions = key?.permissions?.[resource]
  if (!Array.isArray(actions)) return false
  if (action === 'write') {
    return actions.some((a) => ['write', 'create', 'update', 'delete'].includes(a))
  }
  if (action === 'read') return actions.includes('read')
  return false
}

/**
 * Verify an API key is valid (no specific permission). Uses the same fast path:
 * a strategy-resolved `apiKeyScopes` means the key was already validated.
 */
async function verifyKeyOnly(req: PayloadRequest, apiKey: string | null): Promise<boolean> {
  if (resolvedScopes(req)) return true
  if (!apiKey) return false
  const key = await getVerifiedKey(req, apiKey)
  return key !== null
}

// ─────────────────────────────────────────────────────────────────────────────
// Access Control Functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Require a specific permission on an API key, or a scope of the same name on an OAuth
 * access token. Either also needs an owner who may do this without it: with
 * `allowAuthenticatedUsers` that is anyone, otherwise someone who may manage API keys, or
 * an organization. `allowAnyOwner` turns that off.
 *
 * @param resource - Collection slug (e.g., 'posts')
 * @param action - Permission action: 'read' or 'write'
 * @param config - Optional configuration
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   read: requirePermission('posts', 'read'),
 *   create: requirePermission('posts', 'write'),
 * }
 * ```
 */
export function requirePermission(
  resource: string,
  action: string,
  config: ApiKeyPermissionConfig = {}
): Access {
  return permissionRule(config, (has) => has(resource, action))
}

/**
 * Require any one of the specified permissions.
 *
 * @param permissions - Array of {resource, action} pairs (at least one must match)
 * @param config - Optional configuration
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   read: requireAnyPermission([
 *     { resource: 'posts', action: 'read' },
 *     { resource: 'pages', action: 'read' },
 *   ]),
 * }
 * ```
 */
export function requireAnyPermission(
  permissions: PermissionCheck[],
  config: ApiKeyPermissionConfig = {}
): Access {
  return permissionRule(config, async (has) => {
    for (const { resource, action } of permissions) if (await has(resource, action)) return true
    return false
  })
}

/**
 * Require all of the specified permissions.
 *
 * @param permissions - Array of {resource, action} pairs (all must match)
 * @param config - Optional configuration
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   delete: requireAllPermissions([
 *     { resource: 'posts', action: 'write' },
 *     { resource: 'admin', action: 'write' },
 *   ]),
 * }
 * ```
 */
export function requireAllPermissions(
  permissions: PermissionCheck[],
  config: ApiKeyPermissionConfig = {}
): Access {
  return permissionRule(config, async (has) => {
    for (const { resource, action } of permissions) if (!(await has(resource, action))) return false
    return permissions.length > 0
  })
}

/**
 * Allow either an authenticated session, or an API key or OAuth token with the permission.
 *
 * @example
 * ```ts
 * access: {
 *   read: allowSessionOrPermission('posts', 'read'),
 * }
 * ```
 */
export function allowSessionOrPermission(
  resource: string,
  action: string,
  config: Omit<ApiKeyPermissionConfig, 'allowAuthenticatedUsers'> = {}
): Access {
  return requirePermission(resource, action, { ...config, allowAuthenticatedUsers: true })
}

/**
 * Allow either an authenticated session, or an API key or OAuth token with any of the permissions.
 */
export function allowSessionOrAnyPermission(
  permissions: PermissionCheck[],
  config: Omit<ApiKeyPermissionConfig, 'allowAuthenticatedUsers'> = {}
): Access {
  return requireAnyPermission(permissions, { ...config, allowAuthenticatedUsers: true })
}

/**
 * Require a valid API key (no specific permissions checked). An OAuth token is not one:
 * without a permission to look for, nothing says that it was meant for this.
 * Useful for apps that use role-based access and just need to verify the key exists.
 * Anyone's key counts, unless its owner is banned or gone.
 *
 * @example
 * ```ts
 * access: {
 *   read: requireApiKey(),
 * }
 * ```
 */
export function requireApiKey(
  config: Omit<ApiKeyPermissionConfig, 'allowAnyOwner'> = {}
): Access {
  const {
    allowAuthenticatedUsers = false,
    extractApiKey = extractApiKeyFromRequest,
  } = config

  return async ({ req }) => {
    if (scopesOf(req.user, 'oauthToken')) return false
    const apiKey = extractApiKey(req)

    if (allowAuthenticatedUsers && !apiKey && isSessionUser(req.user)) {
      return true
    }

    if (!apiKey && !keyFoundElsewhere(req, extractApiKey)) return false

    return (await verifyKeyOnly(req, apiKey)) && ownerMay(req, apiKey, true)
  }
}
