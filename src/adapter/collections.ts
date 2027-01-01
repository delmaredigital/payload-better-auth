/**
 * Auto-generate Payload collections from Better Auth schema
 *
 * @packageDocumentation
 */

import type {
  Access,
  Config,
  CollectionConfig,
  Field,
  FieldAccess,
  Plugin,
  CollectionBeforeChangeHook,
  CollectionAfterChangeHook,
  PayloadRequest,
} from 'payload'
import { APIError } from 'payload'
import { sql } from 'drizzle-orm'
import type { BetterAuthOptions } from 'better-auth'
import { getAuthTables } from 'better-auth/db'
import type { FirstUserAdminOptions } from '../utils/firstUserAdmin.js'
import { isAdmin, isAdminField, hasAnyRole, DEFAULT_ROLE_FIELD } from '../utils/access.js'
import { isSessionUser } from '../utils/credential.js'
import { payloadMajor } from '../plugin/startupChecks.js'
import { pluralize } from '../utils/collectionSlug.js'
import { AUTH_MODELS, markWithModel } from '../utils/generatePermissions.js'
import { checkBeforeDelete, deleteRecordsWithUsers, userRecords, type DeleteUserOptions } from './deleteUser.js'
import { postgresTransaction } from './transaction.js'

export type { FirstUserAdminOptions }

type BootstrapOptions = Omit<FirstUserAdminOptions, 'defaultRole'> & { defaultRole?: string | string[] }

export type BetterAuthCollectionsOptions = {
  /**
   * Better Auth options. Pass the same options you use for betterAuth().
   * The plugin reads the schema to generate collections.
   */
  betterAuthOptions?: BetterAuthOptions

  /**
   * Collections to skip (they already exist in your config)
   * Default: ['user'] - assumes you have a Users collection
   */
  skipCollections?: string[]

  /**
   * Admin group name for generated collections
   * Default: 'Auth'
   */
  adminGroup?: string

  /**
   * Custom access control for generated collections.
   * By default, only admins can read/delete, and create/update are disabled.
   * An operation you leave out is for administrators. API keys and OAuth tokens
   * are refused by these defaults. A site can replace them in customizeCollection.
   * Signed-in users must belong to the Better Auth users collection.
   */
  access?: CollectionConfig['access']

  /**
   * Whether to pluralize collection slugs (add 's' suffix).
   * Default: true (matches Payload conventions)
   */
  usePlural?: boolean

  /**
   * Configure saveToJWT for session-related fields.
   * This controls which fields are included in JWT tokens.
   * Default: true
   */
  configureSaveToJWT?: boolean

  /**
   * Name of the user property that holds the role(s), e.g. `'roles'` for an
   * array field. Set it once here; every part of the plugin reads it: the
   * first-user-admin guard, the saveToJWT field list, the access helpers
   * (`isAdmin`, `hasRole`, ...), the admin login role gate and the API-key
   * management gate.
   *
   * `firstUserAdmin.roleField` is the older spelling of this same setting and is
   * still accepted. Passing both with different values throws.
   *
   * Better Auth's `fieldName` mapping renames the stored field, which here is
   * also the Payload field name; it does not change Better Auth's own key.
   *
   * @default 'role'
   */
  roleField?: string

  /**
   * Automatically make the first registered user an admin.
   * Enabled by default. Set to `false` to disable, or provide options to customize.
   *
   * @default true
   *
   * @example Disable
   * ```ts
   * betterAuthCollections({
   *   betterAuthOptions: authOptions,
   *   firstUserAdmin: false,
   * })
   * ```
   *
   * @example Custom roles
   * ```ts
   * betterAuthCollections({
   *   betterAuthOptions: authOptions,
   *   firstUserAdmin: {
   *     adminRole: 'super-admin',
   *     defaultRole: 'member',
   *   },
   * })
   * ```
   */
  firstUserAdmin?: boolean | FirstUserAdminOptions

  /**
   * Silence the startup warning printed when `firstUserAdmin: false` turns off the
   * plugin's role-forcing guard. Set it only once you have constrained user creation
   * yourself: the users collection's `access.create` AND the role field's
   * `access.create` must reject anonymous and non-admin callers.
   *
   * Acknowledges that one warning only; it does not change behavior and has no
   * effect unless `firstUserAdmin` is `false`.
   *
   * @default false
   */
  acknowledgeRoleGuardDisabled?: boolean

  /**
   * Deny API/admin access to sensitive credential fields on the collections this
   * plugin manages — session tokens, TOTP secrets and backup codes, verification
   * identifiers/values, stored OAuth tokens, hashed passwords and API keys.
   *
   * Better Auth itself is unaffected (the adapter operates with
   * `overrideAccess: true`); this only closes the Payload REST/GraphQL and
   * admin-UI read path. Without it, anyone the collection's `access.read`
   * admits (admins, by default) can lift live session tokens or TOTP secrets —
   * enough to hijack a session or clone a second factor.
   *
   * - `true` (default): lock the built-in field list per model (see
   *   `defaultSecretFieldsByModel`)
   * - `false`: disable
   * - object: merged over the built-in map (`modelKey -> field names`;
   *   an empty array unlocks that model)
   *
   * Applies to generated collections and to secret fields *added by
   * augmentation* to your pre-existing collections. Fields you defined
   * yourself are never touched.
   *
   * @default true
   */
  secureSecretFields?: boolean | Record<string, string[]>

  /**
   * Deleting a user also deletes their API keys. A key names its owner, a user or an
   * organization, by id only. If you gave an api-key configuration
   * `references: 'organization'`, list its `configId` here, so a user's deletion never
   * takes the keys of an organization that happens to have the same serial id.
   * `[]` says that every key belongs to a user.
   *
   * Without it, deleting a user stops with an error when an organization with the same id
   * has keys.
   */
  organizationApiKeyConfigs?: string[]

  /**
   * Customize a generated collection before it's added to config.
   * Use this to add hooks, modify fields, or adjust any collection setting.
   * Built-in models restore the plugin default for any omitted access operation.
   * Site-defined plugin models keep Payload's signed-in default for those operations.
   *
   * @example
   * ```ts
   * customizeCollection: (modelKey, collection) => {
   *   if (modelKey === 'session') {
   *     return {
   *       ...collection,
   *       hooks: {
   *         afterDelete: [myCleanupHook],
   *       },
   *     }
   *   }
   *   return collection
   * }
   * ```
   */
  customizeCollection?: (
    modelKey: string,
    collection: CollectionConfig
  ) => CollectionConfig
}

/**
 * Secret-bearing fields per Better Auth model key, locked by default via the
 * `secureSecretFields` option. Models a consumer hasn't enabled simply don't
 * exist in `getAuthTables`, so unused entries are inert.
 */
export const defaultSecretFieldsByModel: Record<string, string[]> = {
  account: ['password', 'accessToken', 'refreshToken', 'idToken'],
  apikey: ['key'],
  jwks: ['privateKey'],
  oauthAccessToken: ['accessToken', 'refreshToken'],
  oauthApplication: ['clientSecret'],
  session: ['token'],
  twoFactor: ['secret', 'backupCodes'],
  verification: ['identifier', 'value'],
}

/** Resolve the `secureSecretFields` option to a per-model field map (null = off). */
function resolveSecretFields(
  option: BetterAuthCollectionsOptions['secureSecretFields']
): Record<string, string[]> | null {
  if (option === false) return null
  if (option === undefined || option === true) return defaultSecretFieldsByModel
  return { ...defaultSecretFieldsByModel, ...option }
}

const denyFieldAccess = () => false

/** Deny create/read/update on a field and hide it in the admin UI. */
function lockField<T extends Field>(field: T): T {
  return {
    ...field,
    access: {
      create: denyFieldAccess,
      read: denyFieldAccess,
      update: denyFieldAccess,
    },
    admin: {
      ...('admin' in field ? field.admin : undefined),
      hidden: true,
    },
  } as T
}

/**
 * Lock the named secret fields on a generated collection. When the
 * collection's `useAsTitle` points at a locked field (e.g. `verification`'s
 * `identifier`), fall back to `id` — a locked field would render every row
 * label blank.
 */
function lockSecretFields(
  collection: CollectionConfig,
  secretFields: string[]
): CollectionConfig {
  const useAsTitle = collection.admin?.useAsTitle

  return {
    ...collection,
    admin: {
      ...collection.admin,
      ...(useAsTitle && secretFields.includes(useAsTitle) && { useAsTitle: 'id' }),
    },
    fields: collection.fields.map((field) =>
      'name' in field && field.name && secretFields.includes(field.name)
        ? lockField(field)
        : field
    ),
  }
}

/** req.context key marking a create that was auto-assigned admin as "first user". */
const FIRST_ADMIN_MARKER = '__betterAuthFirstUserAdminAssigned'

/** Deterministic "who was first" ordering: earliest createdAt, then lowest id. */
function compareCreated(
  a: { id: unknown; createdAt?: unknown },
  b: { id: unknown; createdAt?: unknown }
): number {
  const ac = new Date((a.createdAt as string | number | Date) ?? 0).getTime()
  const bc = new Date((b.createdAt as string | number | Date) ?? 0).getTime()
  if (ac !== bc) return ac - bc
  const ai = String(a.id)
  const bi = String(b.id)
  return ai < bi ? -1 : ai > bi ? 1 : 0
}

/** The admin this process bootstrapped, per site, for databases without transactions. */
const firstAdmins = new WeakMap<object, string>()

/**
 * Two transactions don't see each other's new user, so both would count none. On
 * Postgres, hold a lock until this one ends: whoever waited for it counts again and finds
 * the user the other one committed.
 *
 * @returns Whether there may be something new to count
 */
async function waitForOtherFirstUsers(req: PayloadRequest): Promise<boolean> {
  const transactionID = await req.transactionID
  if (!transactionID || req.payload.db?.name !== 'postgres') return false
  await postgresTransaction(req.payload.db, transactionID).execute(
    sql`select pg_advisory_xact_lock(hashtext('@delmaredigital/payload-better-auth'), hashtext('first admin'))`
  )
  return true
}

/**
 * Creates the first-user-admin hooks.
 *
 * Security model (roles are assigned authoritatively on the server):
 * - The FIRST user (no users exist yet) is bootstrapped as admin.
 * - A role supplied in `data` is honored ONLY when an already-authenticated
 *   admin performs the create (e.g. via the Payload admin UI). For
 *   self-service sign-up, `data` is attacker-controllable, so any incoming
 *   role is ignored and `defaultRole` is assigned. This closes the
 *   privilege-escalation path where a client POSTs `{ role: 'admin' }` to the
 *   sign-up endpoint.
 * - On Postgres, sign-ups that find no users wait for each other, so only the
 *   first of them is bootstrapped.
 * - `afterChange` resolves the same race on databases without transactions: if
 *   this user was bootstrap-assigned admin but other admins now exist, only the
 *   canonical first admin is kept and the rest are demoted. Only bootstrap-assigned
 *   admins (flagged per create via context and req.context) are ever demoted,
 *   so admins created deliberately by an existing admin are never touched.
 * - Nested Local API calls share the request's transaction. Failures inside
 *   a transaction propagate because Payload rolls it back; without a
 *   transaction, failures warn and continue with the resolved role.
 */
export function createFirstUserAdminHooks(
  options: BootstrapOptions,
  usersSlug: string
): { before: CollectionBeforeChangeHook; after: CollectionAfterChangeHook } {
  const {
    adminRole = 'admin',
    defaultRole = 'user',
    roleField = 'role',
  } = options
  const defaultRoles = Array.isArray(defaultRole) ? defaultRole : [defaultRole]

  const before: CollectionBeforeChangeHook = async ({ collection, data, operation, req, context }) => {
    if (operation !== 'create') {
      return data
    }

    if (context) delete context[FIRST_ADMIN_MARKER]
    if (req.context) delete req.context[FIRST_ADMIN_MARKER]

    // Honor an incoming role only for an authenticated admin; otherwise force
    // the default. Applied in both the success and error branches (fail closed).
    const byAdmin = matchesUserCollection(req.user, usersSlug) && hasAnyRole(req.user, [adminRole], roleField)
    const field = collection?.flattenedFields.find(f => f.name === roleField)
    const list = field?.type === 'json' || (field && 'hasMany' in field && field.hasMany)
    const fallback = list ? [...defaultRoles] : defaultRole
    const resolvedRole = byAdmin ? (data[roleField] ?? fallback) : fallback
    const inTransaction = Boolean(req.transactionID)

    const countUsers = async () =>
      (await req.payload.count({ collection: usersSlug, overrideAccess: true, req })).totalDocs

    try {
      let totalDocs = await countUsers()
      if (totalDocs === 0 && await waitForOtherFirstUsers(req)) totalDocs = await countUsers()

      if (totalDocs === 0) {
        // Bootstrap the first user as admin; mark so afterChange can resolve
        // a concurrent-signup race to a single admin.
        if (context) context[FIRST_ADMIN_MARKER] = true
        if (req.context) req.context[FIRST_ADMIN_MARKER] = true
        return {
          ...data,
          [roleField]: list ? [adminRole] : adminRole,
        }
      }

      return {
        ...data,
        [roleField]: resolvedRole,
      }
    } catch (error) {
      if (inTransaction) throw error
      // Without a transaction, continue with the same authoritative role.
      console.warn('[betterAuthCollections] Failed to check user count:', error)
      return {
        ...data,
        [roleField]: resolvedRole,
      }
    }
  }

  const after: CollectionAfterChangeHook = async ({ doc, operation, req, context }) => {
    if (operation !== 'create') return doc
    const wasBootstrap = context?.[FIRST_ADMIN_MARKER] || req.context?.[FIRST_ADMIN_MARKER]
    if (context) delete context[FIRST_ADMIN_MARKER]
    if (req.context) delete req.context[FIRST_ADMIN_MARKER]
    if (!wasBootstrap || !hasAnyRole(doc, [adminRole], roleField)) return doc

    const inTransaction = Boolean(req.transactionID)

    try {
      const list = Array.isArray(doc[roleField])
      const users = await req.payload.find({
        collection: usersSlug,
        // JSON list membership has no portable Payload query. Only bootstrap creates get here.
        ...(list ? { pagination: false, limit: 0, select: { [roleField]: true, createdAt: true } } :
          { where: { [roleField]: { equals: adminRole } }, limit: 100 }),
        depth: 0,
        overrideAccess: true,
        req,
      })
      // Keep only the canonical first admin; demote this one if it isn't it. Sign-ups can
      // finish in another order than they started, so `createdAt` alone could name two:
      // within one process, the first to get here stays the one.
      const admins = list ? users.docs.filter(user => hasAnyRole(user, [adminRole], roleField)) : users.docs
      const known = firstAdmins.get(req.payload)
      const [first] = [...(admins as Array<{ id: unknown; createdAt?: unknown }>)].sort(
        compareCreated
      )
      const keep = admins.some(({ id }) => String(id) === known) ? known : String(first?.id)
      if (keep && !inTransaction) firstAdmins.set(req.payload, keep)
      if (admins.length <= 1) return doc
      if (keep === String(doc.id)) return doc

      const demoted = list ? [...defaultRoles] : defaultRole
      await req.payload.update({
        collection: usersSlug,
        id: doc.id as string | number,
        data: { [roleField]: demoted },
        overrideAccess: true,
        req,
      })
      return { ...doc, [roleField]: demoted }
    } catch (error) {
      if (inTransaction) throw error
      console.warn(
        '[betterAuthCollections] first-user-admin race resolution failed:',
        error
      )
      return doc
    }
  }

  return { before, after }
}

/**
 * Inject the first-user-admin hooks (before + after) into a collection.
 */
function injectFirstUserAdminHook(
  collection: CollectionConfig,
  options: BootstrapOptions,
  usersSlug: string
): CollectionConfig {
  const { before, after } = createFirstUserAdminHooks(options, usersSlug)
  const existingBefore = collection.hooks?.beforeChange ?? []
  const existingAfter = collection.hooks?.afterChange ?? []

  return {
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeChange: [
        before,
        ...(Array.isArray(existingBefore) ? existingBefore : [existingBefore]),
      ],
      afterChange: [
        ...(Array.isArray(existingAfter) ? existingAfter : [existingAfter]),
        after,
      ],
    },
  }
}

/** After the site's own hooks: they may still clean up what stands in the way. */
function injectDeleteHook(collection: CollectionConfig, options: DeleteUserOptions): CollectionConfig {
  return {
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeDelete: [...(collection.hooks?.beforeDelete ?? []), checkBeforeDelete(options)],
    },
  }
}

/**
 * Determine if a field should be saved to JWT.
 * Session-critical fields are included, large data fields are excluded.
 */
function getSaveToJWT(
  modelKey: string,
  fieldName: string,
  roleField: string = DEFAULT_ROLE_FIELD
): boolean | undefined {
  // Session fields - include core session data.
  // Use an EXACT allowlist, not suffix matching: a suffix match on 'token' etc.
  // would auto-include any future session field ending in 'Token' (e.g. a
  // plugin's `refreshToken`/`oneTimeToken`), leaking secrets into every JWT.
  if (modelKey === 'session') {
    const includeFields = ['token', 'expiresAt', 'user', 'userId', 'ipAddress', 'userAgent', 'activeOrganizationId', 'activeTeamId']
    const excludeFields = ['createdAt', 'updatedAt']

    if (includeFields.includes(fieldName)) {
      return true
    }
    if (excludeFields.includes(fieldName)) {
      return false
    }
  }

  // User fields - include essential auth data
  if (modelKey === 'user') {
    const includeFields = [roleField, 'email', 'emailVerified', 'name', 'twoFactorEnabled', 'banned']
    const excludeFields = ['image', 'password', 'banReason']

    if (includeFields.includes(fieldName)) {
      return true
    }
    if (excludeFields.includes(fieldName)) {
      return false
    }
  }

  // Account fields - generally not in JWT
  if (modelKey === 'account') {
    return false
  }

  // Verification fields - not in JWT
  if (modelKey === 'verification') {
    return false
  }

  // Default: don't set (let Payload decide)
  return undefined
}

export { pluralize }

function mapFieldType(
  type: string,
  fieldName: string,
  hasReferences: boolean
): Field['type'] {
  if (hasReferences) {
    return 'relationship'
  }

  switch (type) {
    case 'boolean':
      return 'checkbox'
    case 'number':
      return 'number'
    case 'date':
      return 'date'
    case 'string':
      if (fieldName === 'email') return 'email'
      return 'text'
    case 'json':
    case 'object':
      return 'json'
    case 'string[]':
    case 'number[]':
    case 'array':
      // Payload has no native scalar-array field; `json` stores them natively.
      return 'json'
    default:
      return 'text'
  }
}

/** What people see in the admin panel for Better Auth's own tables. Others keep the names Payload makes of their slug. */
const ADMIN_TEXT: Record<string, { labels?: { singular: string; plural: string }; description?: string; columns: string[] }> = {
  session: { description: 'Where people are signed in. Deleting one signs that device out.', columns: ['user', 'userAgent', 'ipAddress', 'expiresAt'] },
  account: { description: 'The ways each person can sign in.', columns: ['user', 'providerId', 'createdAt'] },
  verification: { description: 'Links and codes sent to people that they have not used yet.', columns: ['identifier', 'expiresAt'] },
  twoFactor: {
    labels: { singular: 'Two-Factor Setup', plural: 'Two-Factor Setups' },
    description: 'People who have set up two-factor authentication.',
    columns: ['user', 'verified', 'createdAt'],
  },
  apikey: { labels: { singular: 'API Key', plural: 'All API Keys' }, columns: ['name', 'start', 'expiresAt', 'lastRequest'] },
  passkey: { columns: ['user', 'name', 'createdAt'] },
}

function adminText(modelKey: string, fields: Field[]) {
  const { labels, description, columns } = ADMIN_TEXT[modelKey] ?? {}
  const known = columns?.filter((name) => name === 'createdAt' || fields.some((field) => 'name' in field && field.name === name))
  return { labels, admin: { ...(description && { description }), ...(known && { defaultColumns: known }) } }
}

function collectionFields(
  modelKey: string,
  table: ReturnType<typeof getAuthTables>[string],
  usePlural: boolean,
  configureSaveToJWT: boolean,
  roleField: string,
  collectionSlugs: Record<string, string>,
  existingFields?: Set<string>,
  adminRoles: string[] = ['admin'],
): Field[] {
  const fields: Field[] = []

  for (const [fieldKey, fieldDef] of Object.entries(table.fields)) {
    if (['id', 'createdAt', 'updatedAt'].includes(fieldKey)) {
      continue
    }

    const fieldName = fieldDef.fieldName ?? fieldKey
    // Only treat as a relationship if it references the target's 'id' field.
    // When referencing a non-PK field (e.g., oauthClient.clientId), use a plain
    // text field instead — Payload relationships always FK to 'id', which would
    // cause FK constraint violations for non-PK references.
    const hasReferences = fieldDef.references !== undefined &&
      (!fieldDef.references.field || fieldDef.references.field === 'id')
    const name = hasReferences ? fieldName.replace(/(_id|Id)$/, '') : fieldName
    if (existingFields?.has(name)) continue
    const fieldType = mapFieldType(fieldDef.type as string, fieldKey, hasReferences)

    if (fieldType === 'relationship') {
      const target = fieldDef.references?.model ?? fieldKey.replace(/(_id|Id)$/, '')
      const relationTo = collectionSlugs[target] ?? (usePlural ? pluralize(target) : target)
      const saveToJWT = configureSaveToJWT ? getSaveToJWT(modelKey, name, roleField) : undefined

      fields.push({
        name,
        type: 'relationship',
        relationTo,
        required: fieldDef.required ?? false,
        index: true,
        ...(saveToJWT !== undefined && { saveToJWT }),
      } as Field)
      continue
    }

    const saveToJWT = configureSaveToJWT ? getSaveToJWT(modelKey, name, roleField) : undefined
    const field: Record<string, unknown> = {
      name,
      type: fieldType,
      ...(saveToJWT !== undefined && { saveToJWT }),
    }

    if (fieldDef.required) field.required = true
    if (fieldDef.unique) {
      field.unique = true
      field.index = true
    }

    if (fieldDef.defaultValue != null) field.defaultValue = fieldDef.defaultValue
    if (existingFields) {
      if (fieldKey === TWO_FACTOR_FLAG) field.admin = { readOnly: true }
      if (modelKey === 'user' && fieldDef.input === false) {
        field.access = { update: fieldKey === TWO_FACTOR_FLAG ? onlyBetterAuth : notOnOwnRecord(name, adminRoles, collectionSlugs.user) }
      }
    }

    fields.push(field as Field)
  }

  return fields
}

function generateCollection(
  modelKey: string,
  table: ReturnType<typeof getAuthTables>[string],
  usePlural: boolean,
  adminGroup: string,
  access: CollectionAccess,
  configureSaveToJWT: boolean,
  roleField: string,
  collectionSlugs: Record<string, string>,
): CollectionConfig {
  const slug = collectionSlugs[modelKey]
  const fields = collectionFields(modelKey, table, usePlural, configureSaveToJWT, roleField, collectionSlugs)

  const titleField = ['name', 'email', 'title', 'identifier'].find((f) =>
    fields.some((field) => 'name' in field && field.name === f)
  )

  const indexes = buildCompoundIndexes(table, fields)
  const text = adminText(modelKey, fields)

  return {
    slug,
    ...(text.labels && { labels: text.labels }),
    admin: {
      useAsTitle: titleField ?? 'id',
      group: adminGroup,
      ...text.admin,
    },
    access: { ...access },
    fields,
    ...(indexes.length > 0 && { indexes }),
    timestamps: true,
    // Payload 4 enables versions on every collection by default, which would
    // give sessions, accounts, verifications and API keys a `_versions` table
    // keeping up to 100 historical copies — old tokens and password hashes
    // outliving deletion. The v4 migration guide asks custom auth collections
    // to opt out. Inert on Payload 3, and a `versions` set through
    // `customizeCollection` (which runs after this) still wins.
    versions: false,
    // Better Auth writes server-side without a request user, so createdBy and
    // updatedBy would always be null. Payload 4's default authorship also adds
    // `_rels` tables and field hooks that disable the atomic Postgres path.
    // Payload 3 has no such option (nor a type for it) and ignores it. An
    // `authorship` set through `customizeCollection` still wins.
    ...({ authorship: false } as object),
  }
}

type CollectionAccess = NonNullable<CollectionConfig['access']>

function withDefaults(access: CollectionAccess, fallback: Access): CollectionAccess {
  const given = Object.entries(access).filter(([, rule]) => rule !== undefined)
  return { read: fallback, create: fallback, update: fallback, delete: fallback, ...Object.fromEntries(given) }
}

// Read model keys from the installed plugin's schema so modelName and pluralization
// never decide access, and new tables from a known plugin get the same protection.
const authSchemaPlugins = new Set([
  'organization', 'api-key', 'passkey', 'two-factor', 'jwt', 'oauth-provider', 'oidc-provider',
  'device-authorization', 'siwe', 'sso', 'scim', 'stripe',
])

export function restoreGeneratedAccess(collection: CollectionConfig, defaults: CollectionAccess, versionRead: Access, warnings: string[]) {
  const supplied = Object.fromEntries(Object.entries(collection.access ?? {}).filter(([, rule]) => rule !== undefined))
  const expected = payloadMajor === 3 && collection.versions ? { ...defaults, readVersions: versionRead } : defaults
  const missing = Object.keys(expected).filter(operation => !supplied[operation])
  if (missing.length) {
    warnings.push(`"${collection.slug}": ${missing.join(', ')}`)
  }
  return { ...expected, ...supplied } as CollectionAccess
}

export function warnAboutRestoredAccess(warnings: string[]) {
  if (warnings.length) console.warn(`[betterAuthCollections] Restored default rules omitted by customizeCollection on ${warnings.join('; ')}. Return an explicit rule for each operation you want to change.`)
}

const signedIn: Access = ({ req }) => Boolean(req.user)

// Server-supplied documents can lack the collection attached by HTTP authentication.
function matchesUserCollection(user: PayloadRequest['user'], slug: string): boolean {
  return !user?.collection || user.collection === slug
}

export function scopeGeneratedAccess(access: CollectionAccess, usersSlug: string): CollectionAccess {
  return restrictAccess(access, user => matchesUserCollection(user, usersSlug))
}

function restrictAccess(access: CollectionAccess, accepts: (user: PayloadRequest['user']) => boolean): CollectionAccess {
  type Rule = (args: { req: PayloadRequest }) => unknown
  return Object.fromEntries(
    Object.entries(access as Record<string, Rule>).map(([operation, rule]) => [
      operation,
      (args: { req: PayloadRequest }) => (!args.req.user || accepts(args.req.user)) && rule(args),
    ])
  )
}

/**
 * Translate Better Auth's table-level `indexes` into Payload compound indexes.
 *
 * Better Auth 1.7 moved constraints that used to be implicit into the schema
 * itself (1.7.0–1.7.2 declared `account`'s unique `(issuer, accountId)` this
 * way; 1.7.3 restored the 1.6 account schema, so core tables currently declare
 * none, but plugins can). Passing them through keeps the generated collections
 * a faithful projection of Better Auth's schema instead of a lossy one.
 *
 * Index entries name Better Auth fields; relationship fields are renamed on the
 * Payload side (`userId` → `user`), so map through the generated field list and
 * drop any index we can't fully resolve rather than emitting one that points at
 * a column Payload doesn't have.
 */
function buildCompoundIndexes(
  table: ReturnType<typeof getAuthTables>[string],
  fields: Field[]
): NonNullable<CollectionConfig['indexes']> {
  const tableIndexes = (table as { indexes?: { fields: string[]; unique?: boolean }[] }).indexes
  if (!Array.isArray(tableIndexes) || tableIndexes.length === 0) return []

  const generatedNames = new Set(
    fields.map((f) => ('name' in f ? f.name : undefined)).filter(Boolean) as string[]
  )

  const resolved: NonNullable<CollectionConfig['indexes']> = []
  for (const index of tableIndexes) {
    if (!Array.isArray(index.fields) || index.fields.length === 0) continue

    const mapped: string[] = []
    for (const fieldKey of index.fields) {
      const fieldDef = table.fields[fieldKey]
      const payloadName = fieldDef?.fieldName ?? fieldKey
      // Reference fields become relationships named without the Id suffix.
      const candidate = generatedNames.has(payloadName)
        ? payloadName
        : payloadName.replace(/(_id|Id)$/, '')
      if (!generatedNames.has(candidate)) {
        mapped.length = 0
        break
      }
      mapped.push(candidate)
    }

    if (mapped.length === index.fields.length) {
      resolved.push({ fields: mapped, ...(index.unique && { unique: true }) })
    } else {
      console.warn(
        `[betterAuthCollections] skipping index on '${table.modelName}' — ` +
          `field(s) not present on the generated collection: ${index.fields.join(', ')}`
      )
    }
  }

  return resolved
}

/**
 * Get existing field names from a collection, recursing into presentational
 * containers whose children live at the parent data level (`row`, `collapsible`,
 * and unnamed `tabs`). Named containers (`group`, named tabs) namespace their
 * children, so those are NOT collected as top-level names (only the container's
 * own name is). Without this recursion, a users collection that organizes
 * `email`/`role` inside tabs/rows would have those fields re-added by
 * augmentation, producing duplicate-field config errors.
 */
export function getExistingFieldNames(fields: Field[]): Set<string> {
  const names = new Set<string>()
  collectFieldNames(fields, names)
  return names
}

function collectFieldNames(fields: Field[], names: Set<string>): void {
  for (const field of fields) {
    if ('name' in field && field.name) {
      names.add(field.name)
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      collectFieldNames(field.fields, names)
    } else if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        // Only unnamed tabs keep their fields at the parent (top) level.
        if (!('name' in tab) || !tab.name) {
          collectFieldNames(tab.fields as Field[], names)
        }
      }
    }
  }
}

/**
 * Set `saveToJWT` on the role field when the consumer defined it themselves.
 * The missing-fields pass never touches existing fields, so a hand-written
 * `{ name: 'roles', type: 'json' }` would keep roles out of the JWT — and out
 * of `req.user` on session login — unless it opted in. An explicit
 * `saveToJWT` (true or false) always wins. Recurses through the containers
 * whose children live at the parent data level, matching
 * `getExistingFieldNames`.
 */
function withRoleFieldSaveToJWT(fields: Field[], roleField: string): Field[] {
  return withField(fields, roleField, (field) =>
    'saveToJWT' in field && field.saveToJWT !== undefined ? field : ({ ...field, saveToJWT: true } as Field)
  )
}

/** Change a field of the document itself, also inside rows and tabs. Returns the same array if nothing changed. */
function withField(fields: Field[], name: string, change: (field: Field) => Field): Field[] {
  let changed = false
  const next = fields.map((field) => {
    if ('name' in field && field.name === name) {
      const other = change(field)
      changed ||= other !== field
      return other
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      const inner = withField(field.fields, name, change)
      if (inner !== field.fields) {
        changed = true
        return { ...field, fields: inner }
      }
      return field
    }
    if (field.type === 'tabs') {
      let tabsChanged = false
      const tabs = field.tabs.map((tab) => {
        // Named tabs namespace their children under tab.name — a role field
        // there is not `user[roleField]`, so leave it alone.
        if ('name' in tab && tab.name) return tab
        const inner = withField(tab.fields as Field[], name, change)
        if (inner !== tab.fields) {
          tabsChanged = true
          return { ...tab, fields: inner }
        }
        return tab
      })
      if (tabsChanged) {
        changed = true
        return { ...field, tabs }
      }
      return field
    }
    return field
  })
  return changed ? next : fields
}

/**
 * Better Auth marks what people may not set themselves with `input: false`: whether their
 * second factor is on, whether they are banned. A collection that lets people update
 * their own record must not let them switch those either.
 *
 * Payload leaves a refused field out and saves the rest. So that nobody takes that for a
 * success, a request that would have changed one fails.
 */
function notOnOwnRecord(name: string, adminRoles: string[], userSlug: string): FieldAccess {
  const isAdministrator = isAdminField({ adminRoles })
  return (args) => {
    if (!matchesUserCollection(args.req.user, userSlug)) return false
    if (String(args.req.user?.id) !== String(args.id) || isAdministrator(args)) return true
    const { doc, siblingData } = args as { doc?: Record<string, unknown>; siblingData?: Record<string, unknown> }
    const sent = siblingData?.[name]
    if (doc && sent !== undefined && !sameValue(sent, doc[name])) {
      throw new APIError(`You can't change "${name}" on your own account.`, 403, undefined, true)
    }
    return false
  }
}

/**
 * For what Better Auth and nobody else decides: whether the second factor is on. A user form that
 * was opened before that changed still sends the old value, and writing it back would let people in
 * without their code. So saving a user leaves it alone, for administrators too. Code with
 * `overrideAccess: true`, as Better Auth's own writes, is not asked.
 */
const onlyBetterAuth: FieldAccess = () => false

/** A form sends every field along, unchanged ones too, and dates and empty values in another shape than they are stored. */
function sameValue(sent: unknown, stored: unknown): boolean {
  const plain = (value: unknown) => {
    if (value === undefined || value === null || value === '') return null
    const time = value instanceof Date ? value.getTime() : typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN
    return Number.isNaN(time) ? value : time
  }
  return JSON.stringify(plain(sent)) === JSON.stringify(plain(stored))
}

/** Better Auth's name for the user field that says whether to ask for a code. */
const TWO_FACTOR_FLAG = 'twoFactorEnabled'

/**
 * Augment an existing collection with missing fields from Better Auth schema.
 * This ensures user-defined collections (like 'users') get plugin fields automatically.
 */
export function augmentCollectionWithMissingFields(
  collection: CollectionConfig,
  table: ReturnType<typeof getAuthTables>[string],
  usePlural: boolean,
  modelKey: string,
  configureSaveToJWT = true,
  secretFields?: string[],
  roleField: string = DEFAULT_ROLE_FIELD,
  adminRoles: string[] = ['admin'],
  collectionSlugs: Record<string, string> = {},
): CollectionConfig {
  const missingFields = collectionFields(
    modelKey, table, usePlural, configureSaveToJWT, roleField, collectionSlugs, getExistingFieldNames(collection.fields), adminRoles,
  )

  // The role field already existing on the consumer's collection means the
  // loop above skipped it; give it the same saveToJWT the generated field gets.
  let fields =
    modelKey === 'user' && configureSaveToJWT
      ? withRoleFieldSaveToJWT(collection.fields, roleField)
      : collection.fields

  // The site's own field for the second factor needs the same protection, unless it has a rule
  const flag = modelKey === 'user' && table.fields[TWO_FACTOR_FLAG]
  if (flag) {
    const name = flag.fieldName ?? TWO_FACTOR_FLAG
    fields = withField(fields, name, (field) => {
      const { access } = field as { access?: { update?: unknown } }
      return access?.update ? field : ({ ...field, access: { ...access, update: onlyBetterAuth } } as Field)
    })
  }

  // Return original if no fields to add and none patched
  if (missingFields.length === 0 && fields === collection.fields) {
    return collection
  }

  // Lock secret fields among the ones WE are adding. Fields already defined on
  // the consumer's collection are theirs and are never modified.
  const addedFields = secretFields?.length
    ? missingFields.map((field) =>
        'name' in field && field.name && secretFields.includes(field.name)
          ? lockField(field)
          : field
      )
    : missingFields

  // Return augmented collection
  return {
    ...collection,
    fields: [...fields, ...addedFields],
  }
}

/**
 * Payload plugin that auto-generates collections from Better Auth schema.
 *
 * @example Basic usage
 * ```ts
 * import { betterAuthCollections } from '@delmaredigital/payload-better-auth'
 *
 * export default buildConfig({
 *   plugins: [
 *     betterAuthCollections({
 *       betterAuthOptions: { ... },
 *       skipCollections: ['user'], // Define Users yourself
 *     }),
 *   ],
 * })
 * ```
 *
 * @example With customization callback
 * ```ts
 * betterAuthCollections({
 *   betterAuthOptions: authOptions,
 *   customizeCollection: (modelKey, collection) => {
 *     if (modelKey === 'session') {
 *       return {
 *         ...collection,
 *         hooks: { afterDelete: [cleanupHook] },
 *       }
 *     }
 *     return collection
 *   },
 * })
 * ```
 */
export function betterAuthCollections(
  options: BetterAuthCollectionsOptions = {}
): Plugin {
  return collectionsForAdmin(options)
}

export function collectionsForAdmin(options: BetterAuthCollectionsOptions, adminRole?: string): Plugin {
  const {
    betterAuthOptions = {},
    skipCollections = ['user'],
    adminGroup = 'Auth',
    access,
    usePlural = true,
    configureSaveToJWT = true,
    firstUserAdmin,
    acknowledgeRoleGuardDisabled = false,
    roleField: roleFieldOption,
    secureSecretFields,
    organizationApiKeyConfigs,
    customizeCollection,
  } = options

  const checkAdmin = isAdmin({ adminRoles: [adminRole ?? 'admin'] })
  // Better Auth creates and updates these records through the adapter with overrideAccess.
  const defaults = { read: checkAdmin, create: () => false, update: () => false, delete: checkAdmin }
  const generatedAccess = restrictAccess(access ? withDefaults(access, checkAdmin) : defaults, isSessionUser)

  const secretFieldsByModel = resolveSecretFields(secureSecretFields)

  const roleField = resolveRoleField(
    roleFieldOption,
    typeof firstUserAdmin === 'object' ? firstUserAdmin.roleField : undefined
  )

  return (incomingConfig: Config): Config => {
    const existingCollections = new Map(
      (incomingConfig.collections ?? []).map((c) => [c.slug, c])
    )

    const tables = getAuthTables(betterAuthOptions)
    const declaredDefault: unknown = Object.entries(tables.user.fields).find(([key, field]) => (field.fieldName ?? key) === roleField)?.[1].defaultValue
    const listDefault = Array.isArray(declaredDefault) && declaredDefault.every(value => typeof value === 'string') ? declaredDefault : undefined
    const first = typeof firstUserAdmin === 'object' ? firstUserAdmin : undefined
    const firstUserAdminOptions: BootstrapOptions | null = firstUserAdmin === false ? null : {
      ...first, roleField, defaultRole: first?.defaultRole ?? listDefault,
    }
    const warnings: string[] = []
    const generatedCollections: CollectionConfig[] = []
    const augmentedCollections: CollectionConfig[] = []

    const slugOf = (modelName: string) => usePlural ? pluralize(modelName) : modelName
    const collectionSlugs = Object.fromEntries(Object.entries(tables).map(([key, table]) => [key, slugOf(table.modelName ?? key)]))
    const managedModels = new Set(['user', 'session', 'account', 'verification', 'rateLimit'])
    for (const plugin of betterAuthOptions.plugins ?? []) {
      if (authSchemaPlugins.has(plugin.id)) {
        for (const model of Object.keys(plugin.schema ?? {})) managedModels.add(model)
      }
    }
    const usersSlug = collectionSlugs.user
    if (!usePlural && usersSlug === 'user' && skipCollections.includes('user') &&
        !existingCollections.has('user') && existingCollections.has('users')) {
      throw new Error("[betterAuthCollections] To keep your 'users' collection with usePlural: false, " +
        "set user.modelName to 'users' in the Better Auth options passed to betterAuthCollections() and betterAuth().")
    }
    const deleteOptions: DeleteUserOptions = {
      records: userRecords(tables, slugOf),
      apiKeys: tables.apikey && {
        collection: collectionSlugs.apikey,
        organizations: collectionSlugs.organization,
        organizationConfigs: organizationApiKeyConfigs,
      },
    }

    // Security reminder: with firstUserAdmin disabled, the plugin's role-forcing
    // guard is NOT injected into the user collection, so the consumer must
    // constrain create access themselves. Otherwise Payload's auto-REST exposes
    // an anonymous POST /api/<users> that can seed a row with a privileged role.
    // (Fires once at config-build time — Payload builds the config once.)
    if (firstUserAdmin === false && !acknowledgeRoleGuardDisabled) {
      console.warn(
        `[betterAuthCollections] firstUserAdmin is disabled — the plugin's role-forcing ` +
          `guard is OFF for the "${usersSlug}" collection. You are responsible for preventing ` +
          `privilege escalation: ensure the collection's \`access.create\` AND the role field's ` +
          `\`access.create\` reject anonymous/non-admin callers. Otherwise Payload auto-REST ` +
          `(POST /api/${usersSlug}) may let anyone create a user with an arbitrary role. ` +
          `Once you have done so, set \`acknowledgeRoleGuardDisabled: true\` to silence this warning.`
      )
    }

    for (const [modelKey, table] of Object.entries(tables)) {
      // Calculate slug
      const slug = collectionSlugs[modelKey]

      // Check if this collection already exists
      const existingCollection = existingCollections.get(slug)

      if (existingCollection) {
        // Augment existing collection with missing fields from Better Auth schema
        let augmented = augmentCollectionWithMissingFields(
          existingCollection,
          table,
          usePlural,
          modelKey,
          configureSaveToJWT,
          secretFieldsByModel?.[modelKey],
          roleField,
          adminRole === undefined ? ['admin', firstUserAdminOptions?.adminRole ?? 'admin'] : [adminRole],
          collectionSlugs,
        )

        // Inject first-user-admin hook for user collection
        if (modelKey === 'user' && firstUserAdminOptions) {
          augmented = injectFirstUserAdminHook(augmented, firstUserAdminOptions, usersSlug)
        }

        if (modelKey === 'user') {
          augmented = injectDeleteHook(augmented, deleteOptions)
        }

        if (augmented !== existingCollection) {
          augmentedCollections.push(augmented)
          existingCollections.set(slug, augmented)
        }
        continue
      }

      // Skip if explicitly told to (but still augment if exists above)
      if (skipCollections.includes(modelKey)) {
        continue
      }

      let collection = generateCollection(
        modelKey,
        table,
        usePlural,
        adminGroup,
        generatedAccess,
        configureSaveToJWT,
        roleField,
        collectionSlugs,
      )

      // Lock secret fields before customizeCollection, so the callback stays
      // the final word on the collection's shape.
      const secretFields = secretFieldsByModel?.[modelKey]
      if (secretFields?.length) {
        collection = lockSecretFields(collection, secretFields)
      }

      // Inject first-user-admin hook for user collection
      if (modelKey === 'user' && firstUserAdminOptions) {
        collection = injectFirstUserAdminHook(collection, firstUserAdminOptions, usersSlug)
      }
      if (modelKey === 'user') {
        collection = injectDeleteHook(collection, deleteOptions)
      }

      // Apply customization callback if provided
      if (customizeCollection) {
        collection = customizeCollection(modelKey, collection)
      }

      // Scope even the operations the site left to Payload. On v4, version reads inherit read.
      const rules = managedModels.has(modelKey)
        ? restoreGeneratedAccess(collection, defaults, checkAdmin, warnings)
        : withDefaults(collection.access ?? {}, signedIn)
      if (payloadMajor === 3 && collection.versions && !rules.readVersions) rules.readVersions = signedIn
      generatedCollections.push({ ...collection, access: scopeGeneratedAccess(rules, usersSlug) })
    }

    // Merge: replace augmented collections, add new ones
    const finalCollections = (incomingConfig.collections ?? []).map((c) => {
      const augmented = augmentedCollections.find((a) => a.slug === c.slug)
      return augmented ?? c
    })

    return {
      ...incomingConfig,
      ...(warnings.length && { onInit: async (payload) => {
        warnAboutRestoredAccess(warnings)
        await incomingConfig.onInit?.(payload)
      } }),
      ...(incomingConfig.db && { db: deleteRecordsWithUsers(incomingConfig.db, usersSlug, deleteOptions) }),
      collections: [...finalCollections, ...generatedCollections].map((collection) => {
        const model = AUTH_MODELS.find((key) => managedModels.has(key) && collectionSlugs[key] === collection.slug)
        return model ? markWithModel(collection, model) : collection
      }),
      // Publish the role field so the main plugin, the login view and the access
      // helpers read the same name at runtime.
      custom: {
        ...incomingConfig.custom,
        betterAuth: {
          ...(incomingConfig.custom?.betterAuth as Record<string, unknown> | undefined),
          roleField,
          usePlural,
          collectionSlugs,
        },
      },
    }
  }
}

/**
 * Resolve the single role-field setting from `roleField` and its older
 * spelling `firstUserAdmin.roleField`. Disagreeing values would leave the
 * first-user guard and the access checks reading different properties, so
 * they throw instead.
 */
export function resolveRoleField(topLevel?: string, legacy?: string): string {
  for (const [name, value] of [
    ['roleField', topLevel],
    ['firstUserAdmin.roleField', legacy],
  ] as const) {
    if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
      throw new Error(
        `[betterAuthCollections] \`${name}\` must be a non-empty string; got ${JSON.stringify(value)}.`
      )
    }
  }
  if (topLevel !== undefined && legacy !== undefined && topLevel !== legacy) {
    throw new Error(
      `[betterAuthCollections] \`roleField\` ("${topLevel}") and \`firstUserAdmin.roleField\` ` +
        `("${legacy}") disagree. They are the same setting; set \`roleField\` only.`
    )
  }
  return topLevel ?? legacy ?? DEFAULT_ROLE_FIELD
}
