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
 * Every helper here refuses a request made with an API key, whoever owns the key:
 * a key may do what its permissions say, which is what `requirePermission` checks.
 * `allowApiKeys: true` turns that off for one rule.
 */

import type { Access, FieldAccess, PayloadRequest } from 'payload'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type ApiKeyOptIn = {
  /**
   * Also accept requests made with an API key, as if its owner had signed in.
   * The key's permissions are NOT checked: any key of a matching user passes.
   * @default false
   */
  allowApiKeys?: boolean
}

export type RoleCheckConfig = ApiKeyOptIn & {
  /**
   * Roles considered admin roles.
   * @default ['admin']
   */
  adminRoles?: string[]
  /**
   * User property that holds the role(s). Leave unset to use the `roleField`
   * configured on `betterAuthCollections()` (read from the request's Payload
   * config), which falls back to `'role'`.
   */
  roleField?: string
}

/** Options for the helpers that take their roles as the first argument. */
export type RoleAccessOptions = ApiKeyOptIn & Pick<RoleCheckConfig, 'roleField'>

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
   * Password is handled specially and requires currentPassword.
   * @default ['name']
   */
  allowedFields?: string[]
  /**
   * The user collection slug for password verification.
   */
  userSlug?: string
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
// API Keys
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Was this user authenticated with an API key rather than a session?
 *
 * `betterAuthStrategy` puts `apiKeyScopes` on the user of every API key request
 * (`[]` for a key without permissions) and on no other. Use it in your own rules:
 * `req.user.role` is the role of the key's owner, not something the key was given.
 */
export function isApiKeyUser(user: unknown): boolean {
  return (
    typeof user === 'object' &&
    user !== null &&
    (user as { apiKeyScopes?: unknown }).apiKeyScopes !== undefined
  )
}

/** The user a rule may rely on: nobody, when an API key made the request and the rule didn't allow those. */
function sessionUser(req: PayloadRequest, { allowApiKeys = false }: ApiKeyOptIn): PayloadRequest['user'] {
  return !allowApiKeys && isApiKeyUser(req.user) ? null : req.user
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
 * @param options - User property holding the role(s) (default: `'role'`), or `{ roleField, allowApiKeys }`.
 *   A user authenticated with an API key has no roles here unless `allowApiKeys` is set.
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
 * @param options - User property holding the role(s) (default: `'role'`), or `{ roleField, allowApiKeys }`.
 *   A user authenticated with an API key has no roles here unless `allowApiKeys` is set.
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

/** The user's roles under `roleField`, normalized; empty when absent, or when an API key stands in for the user. */
function readUserRoles(
  user: object | null | undefined,
  { roleField = DEFAULT_ROLE_FIELD, allowApiKeys = false }: RoleAccessOptions
): string[] {
  if (!user || (!allowApiKeys && isApiKeyUser(user))) return []
  return normalizeRoles((user as Record<string, unknown>)[roleField])
}

/**
 * Rules made by helpers that let a user who isn't an admin change every field of a
 * record. The startup check on the users collection looks for them.
 */
export const opensToMembers = new WeakSet<object>()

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
  const { adminRoles = ['admin'], roleField, allowApiKeys } = config

  return ({ req }) => {
    return hasAnyRole(req.user, adminRoles, { roleField: roleFieldFor(req, roleField), allowApiKeys })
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

  const access: Access = ({ req }) => {
    // Admins can access everything
    if (checkAdmin({ req })) return true

    // Non-authenticated users have no access
    const user = sessionUser(req, config)
    if (!user) return false

    // Restrict to own record
    return {
      [idField]: {
        equals: user.id,
      },
    }
  }
  opensToMembers.add(access)
  return access
}

/**
 * Access control: Allow admin OR user updating allowed fields on own record.
 *
 * This is useful for allowing users to update specific fields (like name)
 * on their own profile while preventing them from changing sensitive fields
 * like role.
 *
 * Password changes require `currentPassword` to be provided and validated.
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
    userSlug = 'users',
  } = config
  const checkAdmin = hasAdminRoles(config)

  void userSlug // retained for backward-compatible config shape; no longer used

  return async ({ req, id, data }) => {
    // Admins can update everything
    if (checkAdmin({ req })) return true

    // Must be authenticated
    const user = sessionUser(req, config)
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
 * Access control: Allow any signed-in user. A request made with an API key is
 * not one, unless `allowApiKeys` is set.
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
export function isAuthenticated(options: ApiKeyOptIn = {}): Access {
  const access: Access = ({ req }) => {
    return !!sessionUser(req, options)
  }
  opensToMembers.add(access)
  return access
}

/**
 * Field access control: Allow any signed-in user, but no API key unless
 * `allowApiKeys` is set.
 *
 * @returns Payload field access function
 */
export function isAuthenticatedField(options: ApiKeyOptIn = {}): FieldAccess {
  return ({ req }) => {
    return !!sessionUser(req, options)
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
 *   `roleField`, then `'role'`), or `{ roleField, allowApiKeys }`.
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
  const { roleField, allowApiKeys } = roleOptions(options)

  return ({ req }) => {
    return hasAnyRole(req.user, roles, { roleField: roleFieldFor(req, roleField), allowApiKeys })
  }
}

/**
 * Field access control: Allow users with any of the specified roles.
 *
 * @param roles - Roles that have access
 * @param options - User property holding the role(s) (defaults to the configured
 *   `roleField`, then `'role'`), or `{ roleField, allowApiKeys }`.
 * @returns Payload field access function
 */
export function hasRoleField(roles: string[], options?: string | RoleAccessOptions): FieldAccess {
  const { roleField, allowApiKeys } = roleOptions(options)

  return ({ req }) => {
    return hasAnyRole(req.user, roles, { roleField: roleFieldFor(req, roleField), allowApiKeys })
  }
}

/**
 * Access control: Allow users with all of the specified roles.
 *
 * @param roles - All roles required for access
 * @param options - User property holding the role(s) (defaults to the configured
 *   `roleField`, then `'role'`), or `{ roleField, allowApiKeys }`.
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
  const { roleField, allowApiKeys } = roleOptions(options)

  return ({ req }) => {
    return hasAllRoles(req.user, roles, { roleField: roleFieldFor(req, roleField), allowApiKeys })
  }
}
