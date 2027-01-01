/**
 * Access control utilities for Payload collections.
 *
 * These helpers simplify common access control patterns when using
 * Better Auth with Payload CMS. They handle role checking, self-access
 * patterns, and field-level permissions.
 *
 * @example
 * ```ts
 * import { canUpdateOwnFields, isAdmin, isAdminOrSelf } from '@delmaredigital/payload-better-auth'
 *
 * export const Users: CollectionConfig = {
 *   slug: 'users',
 *   access: {
 *     read: isAdminOrSelf({ adminRoles: ['admin', 'editor'] }),
 *     create: isAdmin(),
 *     update: canUpdateOwnFields({ allowedFields: ['name'] }),
 *     delete: isAdmin(),
 *   },
 * }
 * ```
 *
 * Every helper here refuses a request made with an API key or an OAuth access token,
 * whoever owns it: those may do what their scopes say, which is what
 * `requirePermission` checks. `allowTokens` turns that off for one rule.
 */

import type { Access, FieldAccess, PayloadRequest } from 'payload'
import { isProbe, isSessionUser, scopesOf, scopeSatisfies } from './credential.js'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type TokenOptIn = {
  /**
   * Also accept API keys and OAuth access tokens of a matching user.
   *
   * Name the permission they need, such as `'posts:write'`. `true` accepts any of them,
   * whatever they were given: also a token that an app got only to sign someone in.
   * @default false
   */
  allowTokens?: boolean | string
}

export type RoleCheckConfig = TokenOptIn & {
  /** Only accept users authenticated by this collection. Unset accepts any auth collection. */
  userSlug?: string
  /**
   * Roles considered admin roles.
   * @default ['admin']
   */
  adminRoles?: string[]
  /** Require every listed admin role. Defaults to accepting any one. */
  requireAllRoles?: boolean
  /**
   * User property that holds the role(s). Leave unset to use the `roleField`
   * configured on `betterAuthCollections()` (read from the request's Payload
   * config), which falls back to `'role'`.
   */
  roleField?: string
}

/** Options for the helpers that take their roles as the first argument. */
export type RoleAccessOptions = TokenOptIn & Pick<RoleCheckConfig, 'roleField' | 'userSlug'>

export type SelfAccessConfig = RoleCheckConfig & {
  /**
   * The field to use for user ID comparison.
   * @default 'id'
   */
  idField?: string
}

export type FieldUpdateConfig = SelfAccessConfig & {
  /**
   * Fields the user is allowed to update on their own record.
   * Password changes go through Better Auth.
   * @default ['name']
   */
  allowedFields?: string[]
}

// ─────────────────────────────────────────────────────────────────────────────
// Role Field
// ─────────────────────────────────────────────────────────────────────────────

/** The user property role checks read when no `roleField` is configured. */
export const DEFAULT_ROLE_FIELD = 'role'

/**
 * Read the configured role field from a Payload config.
 *
 * `betterAuthCollections({ roleField })` stores the value at
 * `config.custom.betterAuth.roleField`; every role check in the plugin reads it
 * from there so the name is set once.
 *
 * @param config - A Payload config (or sanitized config), or undefined
 * @returns The configured field name, or `'role'`
 */
export function getRoleField(config: { custom?: Record<string, unknown> } | undefined | null): string {
  const betterAuth = config?.custom?.betterAuth as { roleField?: unknown } | undefined
  const roleField = betterAuth?.roleField
  return typeof roleField === 'string' && roleField ? roleField : DEFAULT_ROLE_FIELD
}

/** Resolve the role field for a request: explicit option, then config, then `'role'`. */
function roleFieldFor(req: PayloadRequest, explicit?: string): string {
  return explicit || getRoleField(req.payload?.config)
}

/** The third argument of the role helpers was the role field alone before it took options. */
function roleOptions(options: string | RoleAccessOptions | undefined): RoleAccessOptions {
  return typeof options === 'string' ? { roleField: options } : (options ?? {})
}

// ─────────────────────────────────────────────────────────────────────────────
// API Keys and OAuth Tokens
// ─────────────────────────────────────────────────────────────────────────────

/** The user a rule may rely on: nobody, for an API key or token the rule didn't allow. */
function trustedUser<T extends object>(user: T | null | undefined, { allowTokens = false, userSlug }: RoleAccessOptions): T | null {
  if (!user || (userSlug !== undefined && Reflect.get(user, 'collection') !== userSlug)) return null
  if (isSessionUser(user)) return user
  if (allowTokens === true) return isProbe(user) ? null : user
  if (!allowTokens) return null
  const [, resource, action] = /^(.*):([^:]*)$/.exec(allowTokens) ?? []
  const scopes = scopesOf(user, 'apiKey') ?? scopesOf(user, 'oauthToken') ?? []
  return resource && action && scopeSatisfies(scopes, resource, action) ? user : null
}

// ─────────────────────────────────────────────────────────────────────────────
// Role Checking Utilities
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Normalize a user's role to an array.
 *
 * Handles various role formats:
 * - Array of roles
 * - Comma-separated string
 * - Single role string
 *
 * @param role - The role value from the user object
 * @returns Array of role strings
 */
export function normalizeRoles(role: unknown): string[] {
  if (Array.isArray(role)) {
    return role.filter((r): r is string => typeof r === 'string')
  }

  // A string is ONE role. We intentionally do NOT comma-split: splitting a value
  // like "super,admin" into ["super", "admin"] let a fragment coincidentally
  // match "admin" and grant access. Use an array for multiple roles (the
  // documented form) rather than a CSV string.
  if (typeof role === 'string') {
    return role ? [role] : []
  }

  return []
}

/**
 * Check if a user has any of the specified roles.
 *
 * @param user - The user object
 * @param roles - Roles to check for
 * @param options - User property holding the role(s) (default: `'role'`), or `{ roleField, userSlug, allowTokens }`.
 *   An API key or OAuth token has no roles here unless `allowTokens` is set.
 * @returns True if user has at least one matching role
 *
 * @example
 * ```ts
 * const user = { role: ['admin', 'editor'] }
 * hasAnyRole(user, ['admin']) // true
 * hasAnyRole(user, ['superadmin']) // false
 * hasAnyRole({ roles: ['admin'] }, ['admin'], 'roles') // true
 * ```
 */
export function hasAnyRole(
  user: object | null | undefined,
  roles: string[],
  options?: string | RoleAccessOptions
): boolean {
  const userRoles = readUserRoles(user, roleOptions(options))
  return userRoles.some((role) => roles.includes(role))
}

/**
 * Check if a user has all of the specified roles.
 *
 * @param user - The user object
 * @param roles - Roles to check for
 * @param options - User property holding the role(s) (default: `'role'`), or `{ roleField, userSlug, allowTokens }`.
 *   An API key or OAuth token has no roles here unless `allowTokens` is set.
 * @returns True if user has all matching roles
 *
 * @example
 * ```ts
 * const user = { role: ['admin', 'editor'] }
 * hasAllRoles(user, ['admin', 'editor']) // true
 * hasAllRoles(user, ['admin', 'superadmin']) // false
 * ```
 */
export function hasAllRoles(
  user: object | null | undefined,
  roles: string[],
  options?: string | RoleAccessOptions
): boolean {
  const userRoles = readUserRoles(user, roleOptions(options))
  if (userRoles.length === 0) return false
  return roles.every((role) => userRoles.includes(role))
}

/** The user's roles under `roleField`, normalized; empty when absent, or when a key or token stands in for the user. */
function readUserRoles(
  user: object | null | undefined,
  { roleField = DEFAULT_ROLE_FIELD, ...options }: RoleAccessOptions
): string[] {
  const trusted = trustedUser(user, options)
  return trusted ? normalizeRoles((trusted as Record<string, unknown>)[roleField]) : []
}

// ─────────────────────────────────────────────────────────────────────────────
// Access Control Functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Check if the current request user has admin roles.
 *
 * Use this as a reusable check within access functions.
 *
 * @param config - Configuration with admin roles
 * @returns Access check function
 */
export function hasAdminRoles(
  config: RoleCheckConfig = {}
): (args: { req: PayloadRequest }) => boolean {
  const { adminRoles = ['admin'], roleField, allowTokens, userSlug } = config

  const matches = config.requireAllRoles ? hasAllRoles : hasAnyRole
  return ({ req }) => {
    return matches(req.user, adminRoles, { roleField: roleFieldFor(req, roleField), allowTokens, userSlug })
  }
}

/**
 * Access control: Only allow users with admin roles.
 *
 * @param config - Configuration with admin roles
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   delete: isAdmin({ adminRoles: ['admin', 'superadmin'] }),
 * }
 * ```
 */
export function isAdmin(config: RoleCheckConfig = {}): Access {
  const checkAdmin = hasAdminRoles(config)

  return ({ req }) => {
    return checkAdmin({ req })
  }
}

/**
 * Field access control: Only allow users with admin roles.
 *
 * @param config - Configuration with admin roles
 * @returns Payload field access function
 *
 * @example
 * ```ts
 * fields: [
 *   {
 *     name: 'role',
 *     type: 'select',
 *     access: {
 *       update: isAdminField({ adminRoles: ['admin'] }),
 *     },
 *   },
 * ]
 * ```
 */
export function isAdminField(config: RoleCheckConfig = {}): FieldAccess {
  const checkAdmin = hasAdminRoles(config)

  return ({ req }) => {
    return checkAdmin({ req })
  }
}

/**
 * Access control: Allow admin OR the user accessing their own record.
 *
 * Returns a query constraint for non-admin users to limit access
 * to their own records only.
 *
 * @param config - Configuration with admin roles and ID field
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   read: isAdminOrSelf({ adminRoles: ['admin'] }),
 * }
 * ```
 *
 * On `update` of your users collection it lets people change every field of their own
 * record, the role included, unless each field has its own rule. Use
 * `canUpdateOwnFields` there.
 */
export function isAdminOrSelf(config: SelfAccessConfig = {}): Access {
  const { idField = 'id' } = config
  const checkAdmin = hasAdminRoles(config)

  return ({ req }) => {
    // Admins can access everything
    if (checkAdmin({ req })) return true

    // Non-authenticated users have no access
    const user = trustedUser(req.user, config)
    if (!user) return false

    // Restrict to own record
    return {
      [idField]: {
        equals: user.id,
      },
    }
  }
}

/**
 * Access control: Allow admin OR user updating allowed fields on own record.
 *
 * This is useful for allowing users to update specific fields (like name)
 * on their own profile while preventing them from changing sensitive fields
 * like role.
 *
 * Password changes go through Better Auth. By default any auth collection can match.
 *
 * @param config - Configuration with admin roles, allowed fields, and user slug
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   update: canUpdateOwnFields({
 *     adminRoles: ['admin'],
 *     allowedFields: ['name', 'image'],
 *     userSlug: 'users',
 *   }),
 * }
 * ```
 */
export function canUpdateOwnFields(config: FieldUpdateConfig = {}): Access {
  const {
    allowedFields = ['name'],
    idField = 'id',
  } = config
  const checkAdmin = hasAdminRoles(config)

  return async ({ req, id, data }) => {
    // Admins can update everything
    if (checkAdmin({ req })) return true

    // Must be authenticated
    const user = trustedUser(req.user, config)
    if (!user) return false

    // Must be updating own record. Normalize types: ids may be numbers (SERIAL)
    // or strings (UUID/text) and can arrive as either across the two idTypes, so
    // a strict `!==` would wrongly deny (or, if coerced elsewhere, allow).
    const userId: unknown = Reflect.get(user, idField)
    if (userId == null || id == null || String(userId) !== String(id) || !data) {
      return false
    }

    const dataKeys = Object.keys(data)

    // Password changes are NOT handled here. Verifying the current password in
    // an access function meant calling `payload.login` on every check — an
    // unauthenticated-at-this-layer, unthrottled brute-force oracle against the
    // user's own password. Password changes must go through Better Auth's native
    // change-password flow (`authClient.changePassword`), which requires the
    // current password AND is rate-limited. So we deny any update that touches
    // password fields and let Better Auth own that operation.
    if (dataKeys.includes('password') || dataKeys.includes('currentPassword')) {
      return false
    }

    // Check all fields are within the allowlist (top-level keys only).
    const hasDisallowed = dataKeys.some((key) => !allowedFields.includes(key))
    return !hasDisallowed
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Authenticated Access
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Access control: Allow any signed-in user. An API key or OAuth token is not one,
 * unless `allowTokens` is set.
 *
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   read: isAuthenticated(),
 * }
 * ```
 */
export function isAuthenticated(options: TokenOptIn = {}): Access {
  return ({ req }) => {
    return !!trustedUser(req.user, options)
  }
}

/**
 * Field access control: Allow any signed-in user, but no API key or OAuth token
 * unless `allowTokens` is set.
 *
 * @returns Payload field access function
 */
export function isAuthenticatedField(options: TokenOptIn = {}): FieldAccess {
  return ({ req }) => {
    return !!trustedUser(req.user, options)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Role-Based Access
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Access control: Allow users with any of the specified roles.
 *
 * @param roles - Roles that have access
 * @param options - User property holding the role(s) (defaults to the configured
 *   `roleField`, then `'role'`), or `{ roleField, userSlug, allowTokens }`.
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   read: hasRole(['admin', 'editor', 'viewer']),
 *   update: hasRole(['admin', 'editor']),
 * }
 * ```
 */
export function hasRole(roles: string[], options?: string | RoleAccessOptions): Access {
  const { roleField, allowTokens, userSlug } = roleOptions(options)

  return ({ req }) => {
    return hasAnyRole(req.user, roles, { roleField: roleFieldFor(req, roleField), allowTokens, userSlug })
  }
}

/**
 * Field access control: Allow users with any of the specified roles.
 *
 * @param roles - Roles that have access
 * @param options - User property holding the role(s) (defaults to the configured
 *   `roleField`, then `'role'`), or `{ roleField, userSlug, allowTokens }`.
 * @returns Payload field access function
 */
export function hasRoleField(roles: string[], options?: string | RoleAccessOptions): FieldAccess {
  const { roleField, allowTokens, userSlug } = roleOptions(options)

  return ({ req }) => {
    return hasAnyRole(req.user, roles, { roleField: roleFieldFor(req, roleField), allowTokens, userSlug })
  }
}

/**
 * Access control: Allow users with all of the specified roles.
 *
 * @param roles - All roles required for access
 * @param options - User property holding the role(s) (defaults to the configured
 *   `roleField`, then `'role'`), or `{ roleField, userSlug, allowTokens }`.
 * @returns Payload access function
 *
 * @example
 * ```ts
 * access: {
 *   delete: requireAllRoles(['admin', 'verified']),
 * }
 * ```
 */
export function requireAllRoles(roles: string[], options?: string | RoleAccessOptions): Access {
  const { roleField, allowTokens, userSlug } = roleOptions(options)

  return ({ req }) => {
    return hasAllRoles(req.user, roles, { roleField: roleFieldFor(req, roleField), allowTokens, userSlug })
  }
}
