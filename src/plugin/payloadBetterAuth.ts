import type { Auth, BetterAuthOptions } from 'better-auth'
import { getAuthTables } from 'better-auth/db'
import type { BasePayload, CollectionConfig, Plugin } from 'payload'
import {
  collectionsForAdmin, getExistingFieldNames, pluralize, resolveRoleField, restoreGeneratedAccess, scopeGeneratedAccess, warnAboutRestoredAccess,
  type BetterAuthCollectionsOptions,
} from '../adapter/collections.js'
import { detectDbType, payloadAdapter, type PayloadAdapterConfig } from '../adapter/index.js'
import { canUpdateOwnFields, hasAdminRoles, isAdmin, isAdminOrSelf } from '../utils/access.js'
import { detectEnabledPlugins } from '../utils/detectEnabledPlugins.js'
import {
  betterAuthStrategy, createBetterAuthPlugin,
  type BetterAuthPluginOptions, type BetterAuthPluginAdminOptions,
} from './index.js'
import { httpRules, apiKeyRolePolicy } from './httpRules.js'
import { checkSchemaNames, payloadMajor, roleInputFixes } from './startupChecks.js'

type Advanced = NonNullable<BetterAuthOptions['advanced']>
type Configured<O extends BetterAuthOptions> = O & {
  database: NonNullable<BetterAuthOptions['database']>
  basePath: string
  advanced: Advanced & { database: NonNullable<Advanced['database']> }
}

export type PayloadBetterAuthOptions<O extends BetterAuthOptions = BetterAuthOptions> =
  Omit<BetterAuthCollectionsOptions, 'betterAuthOptions'> &
  Omit<BetterAuthPluginOptions, 'createAuth' | 'admin'> & {
    options: O
    auth: (options: Configured<O>, payload: BasePayload) => Auth<Configured<O>> | Promise<Auth<Configured<O>>>
    admin?: Omit<BetterAuthPluginAdminOptions, 'betterAuthOptions'>
    adapter?: Omit<NonNullable<PayloadAdapterConfig['adapterConfig']>, 'idType'>
  }

function generation(payload: BasePayload, options: BetterAuthOptions, dbType = detectDbType(payload)) {
  const expected = dbType === 'mongodb' ? undefined : payload.db.defaultIDType === 'number' ? 'serial' : 'uuid'
  const given = options.advanced?.database?.generateId
  // false leaves UUIDs and ObjectIds to Payload. Serial IDs also need Better Auth's numeric coercion.
  const compatibleTextSetting = expected !== 'serial' && (given === false || typeof given === 'function')
  if (given !== undefined && given !== expected && !compatibleTextSetting) {
    const fix = expected ? `set advanced.database.generateId to '${expected}'` : 'remove advanced.database.generateId so MongoDB supplies ObjectIds'
    throw new Error(`[payloadBetterAuth] For ${dbType} with ${payload.db.defaultIDType} IDs, ${fix}.`)
  }
  return given ?? expected
}

function checkRoleInput(options: BetterAuthOptions, fields: ReturnType<typeof getAuthTables>[string]['fields'], role: string) {
  for (const fix of roleInputFixes(options, role, fields)) throw new Error(`[payloadBetterAuth] ${fix}`)
}

function prepareUsers(
  existing: CollectionConfig | undefined,
  slug: string,
  userFields: ReturnType<typeof getAuthTables>[string]['fields'],
  role: string,
  fallbackRole: string | undefined,
  adminRole: string,
  loginRoles: string[] | null,
  requireAllRoles?: boolean,
): CollectionConfig {
  const siteAuth = existing?.auth || {}
  if (siteAuth === true || (existing?.auth && !siteAuth.disableLocalStrategy)) {
    throw new Error(`[payloadBetterAuth] "${slug}" uses Payload login. Set auth.disableLocalStrategy: true on that collection to use Better Auth.`)
  }
  const roleCheck = { adminRoles: [adminRole] }
  const name = userFields.name.fieldName ?? 'name'
  const fields: CollectionConfig['fields'] = existing?.fields ?? [
    { name: userFields.email.fieldName ?? 'email', type: 'email', required: true, unique: true },
    { name: userFields.emailVerified.fieldName ?? 'emailVerified', type: 'checkbox', defaultValue: false },
    { name, type: 'text' },
    { name: userFields.image.fieldName ?? 'image', type: 'text' },
  ]
  const strategy = betterAuthStrategy({ idType: 'auto' })
  const strategies = siteAuth.strategies ?? []
  const defaults = scopeGeneratedAccess({
    read: isAdminOrSelf(roleCheck),
    create: isAdmin(roleCheck),
    update: canUpdateOwnFields({ allowedFields: [name], ...roleCheck }),
    delete: isAdmin(roleCheck),
    ...(payloadMajor === 3 && existing?.versions && { readVersions: isAdmin(roleCheck) }),
    ...(loginRoles && { admin: hasAdminRoles({ adminRoles: loginRoles, requireAllRoles: requireAllRoles && loginRoles.length > 0 }) }),
  }, slug)
  const access = { ...existing?.access }
  for (const op of Object.keys(defaults) as (keyof typeof defaults)[]) {
    if (!access[op]) Object.assign(access, { [op]: defaults[op] })
  }
  return {
    slug,
    ...(!existing && { versions: false, authorship: false }),
    ...existing,
    auth: {
      ...siteAuth,
      disableLocalStrategy: siteAuth.disableLocalStrategy ?? true,
      strategies: strategies.some(s => s.name === strategy.name) ? strategies : [...strategies, strategy],
    },
    access,
    fields: fallbackRole !== undefined ? [...fields, {
      name: role, type: 'select', defaultValue: fallbackRole,
      options: [...new Set([fallbackRole, adminRole])].map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })),
    }] : fields,
  }
}

const trimPath = (path: string) => path.replace(/\/+$/, '')

function authMount(options: BetterAuthOptions, apiRoute: string, authBasePath?: string) {
  const api = trimPath(apiRoute)
  const url = typeof options.baseURL === 'object' ? options.baseURL.fallback : options.baseURL ?? process.env.BETTER_AUTH_URL
  const urlPath = url ? trimPath(new URL(url).pathname) : ''
  const path = trimPath(options.basePath ?? urlPath)
  const underAPI = path && (path === api || path.startsWith(api + '/'))
  const mount = trimPath(authBasePath ?? (underAPI ? path.slice(api.length) : '/auth'))
  if (mount && (!mount.startsWith('/') || mount.includes('//'))) {
    throw new Error("[payloadBetterAuth] Set authBasePath to a path starting with '/', such as '/auth'.")
  }
  return { mount, urlPath }
}

/** Compose the schema generator and runtime plugin around a single Better Auth configuration. */
export function payloadBetterAuth<const O extends BetterAuthOptions>({
  options, auth, admin, adapter, authBasePath, autoRegisterEndpoints, autoInjectAdminComponents, ...collections
}: PayloadBetterAuthOptions<O>): Plugin {
  const tables = getAuthTables(options)
  const userModel = tables.user.modelName ?? 'user'
  const usersSlug = collections.usePlural === false ? userModel : pluralize(userModel)
  const first = typeof collections.firstUserAdmin === 'object' ? collections.firstUserAdmin : undefined
  const requested = admin?.login?.requiredRole
  const adminRole = first?.adminRole ?? 'admin'
  const requiredRole = requested === undefined ? adminRole : requested
  const loginRoles = Array.isArray(requiredRole) ? requiredRole : requiredRole === null ? [] : [requiredRole]
  const role = resolveRoleField(collections.roleField ?? first?.roleField ?? tables.user.fields.role?.fieldName, first?.roleField)
  // The login checks the Better Auth session. A Payload-only role would never reach it.
  const userFields = tables.user.fields
  const declaredRole = Object.entries(userFields).find(([key, field]) => (field.fieldName ?? key) === role)?.[1]
  const defaultRole = first?.defaultRole ?? (typeof declaredRole?.defaultValue === 'string' ? declaredRole.defaultValue : 'user')
  return async config => {
    checkRoleInput(options, userFields, role)
    const all = config.collections ?? []
    const existing = all.find(c => c.slug === usersSlug)
    const usesUsersForAdmin = !config.admin?.user || config.admin.user === usersSlug
    const stockRoleGate = requiredRole !== null && usesUsersForAdmin &&
      autoInjectAdminComponents !== false && !admin?.disableLoginView && !admin?.loginViewComponent
    const checksLoginRoles = stockRoleGate || (usesUsersForAdmin && !existing?.access?.admin)
    if (checksLoginRoles && collections.firstUserAdmin !== false && requested != null &&
        (!loginRoles.includes(adminRole) || (admin?.login?.requireAllRoles && loginRoles.some(role => role !== adminRole)))) {
      throw new Error(`[payloadBetterAuth] The first administrator has role '${adminRole}'. Set admin.login.requiredRole to accept that role, or change firstUserAdmin.adminRole.`)
    }
    const existingRole = existing && getExistingFieldNames(existing.fields).has(role)
    if (!existingRole && !declaredRole && userFields[role]) {
      throw new Error(`[payloadBetterAuth] Better Auth stores '${role}' as '${userFields[role].fieldName}'. Set roleField to that stored name.`)
    }
    const siteOptions = existing || declaredRole ? options : {
      ...options,
      user: { ...options.user, additionalFields: {
        ...options.user?.additionalFields,
        [role]: { type: 'string' as const, input: false, defaultValue: defaultRole },
      } },
    }
    const schema = siteOptions === options ? tables : getAuthTables(siteOptions)
    const collect = collectionsForAdmin({
      ...collections, roleField: role, betterAuthOptions: siteOptions,
      ...(collections.firstUserAdmin !== false && { firstUserAdmin: { ...first, adminRole, ...(!existing && { defaultRole }) } }),
    }, adminRole)
    const users = prepareUsers(existing, usersSlug, schema.user.fields, role, siteOptions === options ? undefined : defaultRole, adminRole, requiredRole === null ? null : loginRoles, admin?.login?.requireAllRoles)
    const filled = existing ? (['read', 'create', 'update', 'delete', 'admin', 'readVersions'] as const)
      .filter(op => !existing.access?.[op] && users.access?.[op]) : []
    const collected = await collect({
      ...config,
      admin: { ...config.admin, user: config.admin?.user ?? usersSlug },
      collections: existing ? all.map(c => c === existing ? users : c) : [users, ...all],
    })
    const customize = collections.customizeCollection
    const warnings: string[] = []
    if (!existing && customize) {
      collected.collections = collected.collections?.map(c => {
        if (c.slug !== usersSlug) return c
        const defaults = { ...c.access }
        const customized = customize('user', c)
        const rules = restoreGeneratedAccess(customized, defaults, defaults.create!, warnings)
        return { ...customized, access: scopeGeneratedAccess(rules, usersSlug) }
      })
    }

    const { mount, urlPath } = authMount(options, config.routes?.api ?? '/api', authBasePath)
    const passkeys = !admin?.disableLoginView && admin?.login?.enablePasskey !== false && detectEnabledPlugins(options).hasPasskey
    return createBetterAuthPlugin({
      authBasePath: mount, autoRegisterEndpoints, autoInjectAdminComponents,
      admin: {
        ...admin,
        login: { ...admin?.login, requiredRole },
        loginViewComponent: admin?.loginViewComponent ?? (passkeys
          ? '@delmaredigital/payload-better-auth/components/login-passkey#LoginViewWrapperWithPasskey' : undefined),
        betterAuthOptions: siteOptions,
      },
      createAuth: async payload => {
        const apiRoute = payload.config.routes.api ?? '/api'
        if (autoRegisterEndpoints !== false && !trimPath(apiRoute)) {
          throw new Error("[payloadBetterAuth] Set routes.api to a non-root path such as '/api' so Payload can route the auth endpoints.")
        }
        if (autoRegisterEndpoints !== false && apiRoute.endsWith('/')) {
          throw new Error(`[payloadBetterAuth] Set routes.api to '${trimPath(apiRoute)}' without a trailing slash.`)
        }
        const expectedPath = trimPath(apiRoute) + mount
        const basePath = options.basePath ?? expectedPath
        if (autoRegisterEndpoints !== false && trimPath(basePath) !== trimPath(expectedPath)) {
          throw new Error(`[payloadBetterAuth] Set options.basePath to '${expectedPath}' or change authBasePath to match the route.`)
        }
        if (stockRoleGate && payload.config.admin.user === usersSlug) {
          if ((existing && !declaredRole) || declaredRole?.returned === false) {
            throw new Error(`[payloadBetterAuth] The admin login needs '${role}' in the Better Auth session. Declare it in options.user.additionalFields with input: false and returned: true, or set admin.login.requiredRole to null for a site-managed gate.`)
          }
          if (admin?.login?.requireAllRoles && new Set(loginRoles).size > 1 &&
              declaredRole?.type !== 'string[]' && declaredRole?.type !== 'json') {
            throw new Error(`[payloadBetterAuth] To require multiple admin roles, declare '${role}' as a string[] in options.user.additionalFields, or turn off admin.login.requireAllRoles.`)
          }
        }
        warnAboutRestoredAccess(warnings)
        if (filled.length) {
          console.warn(`[payloadBetterAuth] Filled missing access rules on "${usersSlug}": ${filled.join(', ')}. Define those operations on the collection to override the defaults.`)
        }
        const adminUser = payload.config.admin.user
        if (adminUser !== usersSlug && autoInjectAdminComponents !== false && !admin?.disableLoginView &&
            !payload.collections[adminUser]?.config.auth?.strategies?.some(s => s.name === 'better-auth')) {
          console.warn(`[payloadBetterAuth] admin.user is "${adminUser}". To sign in to the admin panel with Better Auth, set admin.user to "${usersSlug}".`)
        }
        const generateId = generation(payload, options, adapter?.dbType)
        const rules = httpRules(payload, apiKeyRolePolicy({ ...admin, login: { ...admin?.login, requiredRole } }))
        const configured = {
          ...siteOptions, basePath,
          plugins: [...(siteOptions.plugins ?? []), rules],
          database: options.database ?? payloadAdapter({ payloadClient: payload, adapterConfig: adapter }),
          advanced: { ...options.advanced, database: { ...options.advanced?.database, ...(generateId !== undefined && { generateId }) } },
        }
        const instance = await auth(configured, payload)
        if (instance.options !== configured) checkSchemaNames(schema, getAuthTables(instance.options))
        if (!instance.options.plugins?.some(plugin => plugin === rules)) {
          throw new Error('[payloadBetterAuth] Pass the supplied options.plugins to betterAuth() so the HTTP access rules are installed.')
        }
        const context = await instance.$context
        const effective = context?.options ?? instance.options
        checkRoleInput(effective, getAuthTables(effective).user.fields, role)
        // Better Auth's router uses the resolved URL's path, including one supplied through the environment.
        if (autoRegisterEndpoints !== false) {
          const resolvedURL = context?.baseURL
          const resolvedPath = resolvedURL ? trimPath(new URL(resolvedURL).pathname) : urlPath
          if (resolvedPath && resolvedPath !== trimPath(expectedPath)) {
            throw new Error(`[payloadBetterAuth] Better Auth's base URL uses '${resolvedPath}'. Use an origin without a path for baseURL or BETTER_AUTH_URL, or mount auth at '${resolvedPath}'.`)
          }
        }
        return instance
      },
    })(collected)
  }
}
