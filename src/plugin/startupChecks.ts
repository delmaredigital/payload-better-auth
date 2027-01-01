import type { BasePayload, Config, SanitizedCollectionConfig } from 'payload'
import { getAuthTables } from 'better-auth/db'
import * as payloadExports from 'payload'
import { getRoleField, normalizeRoles } from '../utils/access.js'
import { isApiKeyRequest } from '../utils/apiKeyRequest.js'
import { probeWith } from '../utils/credential.js'

/** A factory may close over different options. Check that Payload has the table and field
 * names that Better Auth will use. Types, constraints and defaults are outside this check. */
export function checkSchemaNames(schema: ReturnType<typeof getAuthTables>, runtimeTables: ReturnType<typeof getAuthTables>) {
  for (const key of new Set([...Object.keys(schema), ...Object.keys(runtimeTables)])) {
    const planned = schema[key]
    const table = runtimeTables[key]
    if (!planned || !table || planned.modelName !== table.modelName ||
        Object.keys(planned.fields).length !== Object.keys(table.fields).length ||
        Object.entries(table.fields).some(([key, field]) => !planned.fields[key] ||
          (field.fieldName ?? key) !== (planned.fields[key].fieldName ?? key))) {
      throw new Error(`[payloadBetterAuth] The auth factory changed the schema for '${key}'. Declare its plugins in options.plugins and pass the supplied options to betterAuth().`)
    }
  }
}

/** The Payload this plugin loaded. Payload 3 has `createLocalReq`, which Payload 4 dropped. */
export const payloadMajor = 'createLocalReq' in payloadExports ? 3 : 4

/**
 * Stop a site whose Payload is not the one this plugin loaded, as in an npm workspace
 * where a Payload 3 app and a Payload 4 app share one copy of the plugin. Its admin
 * components and requests would be made for the wrong major. Payload asks for the
 * database adapter before it connects, so nothing has been written yet.
 */
export function refuseAnotherPayload(config: Config): Config {
  const { db } = config
  if (!db?.init) return config
  return {
    ...config,
    db: {
      ...db,
      init: (args) => {
        // Payload 4 gives every collection a `validate` rule. Payload 3 has none.
        const site = args.payload.config.collections.some(({ access }) => 'validate' in access) ? 4 : 3
        if (site !== payloadMajor) {
          throw new Error(
            `[payload-better-auth] This plugin loaded Payload ${payloadMajor}, but your site runs on Payload ${site}. ` +
            'If several apps share one node_modules, give each app its own copy of the plugin and of `payload`. ' +
            'Nothing was written to the database.'
          )
        }
        return db.init(args)
      },
    },
  }
}

type Rule = (args: Record<string, unknown>) => unknown

/** What a rule answers this user, or `undefined` when it fails for them. */
async function ask(payload: BasePayload, rule: unknown, user: object | null, args: Record<string, unknown>) {
  // How Payload 3 treats a rule that was set to `undefined`.
  if (!rule) return Boolean(user)
  const req = { user, payload, payloadAPI: 'REST', headers: new Headers(), context: {}, query: {}, t: (key: string) => key }
  try {
    return await (rule as Rule)({ req, ...args })
  } catch {
    return undefined
  }
}

const madeUpIDs = ({ db }: BasePayload) => db.defaultIDType === 'number'
  ? [2147483646, 2147483647]
  : ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']

/** Someone who doesn't exist, with this role in whichever shape the site stores roles. */
function madeUpUser(payload: BasePayload, { auth, flattenedFields, slug }: SanitizedCollectionConfig, role?: string) {
  const roleField = getRoleField(payload.config)
  const field = flattenedFields.find(({ name }) => name === roleField) as
    { access?: { update?: Rule }; defaultValue?: unknown; hasMany?: boolean } | undefined
  const value = role ?? (typeof field?.defaultValue === 'string' ? field.defaultValue : 'user')
  const canHaveRole = Boolean(field || auth?.strategies?.length)
  const user = {
    id: madeUpIDs(payload)[0], collection: slug, email: 'someone@example.invalid',
    ...(canHaveRole && { [roleField]: field?.hasMany ? [value] : value }),
  }
  return { canHaveRole, field, roleField, user }
}

/**
 * Warn about access rules that let the wrong people, or apps, at accounts. Only a warning:
 * stopping would take down sites that already run.
 *
 * It asks the rules themselves, on behalf of someone made up, once every plugin has had
 * its say. So it sees missing rules, the site's own and wrapped ones alike. It can't see
 * hooks, and a rule that fails for the made-up user isn't judged.
 */
export async function warnAboutOpenRules(payload: BasePayload, auth?: unknown): Promise<void> {
  warnAboutRoleInput(payload, auth)
  await warnAboutOpenUsers(payload)
  await warnAboutOpenTokens(payload, auth)
}

export function* roleInputFixes(options: Parameters<typeof getAuthTables>[0], role: string, fields = getAuthTables(options).user.fields) {
  for (const [key, field] of Object.entries(fields)) {
    if ((field.fieldName ?? key) !== role) continue
    if (field.input !== false) {
      yield `Set \`input: false\` on \`user.additionalFields.${key}\` in your Better Auth options.`
      continue
    }
    // Better Auth's request parser applies plugin fields after additionalFields.
    const override = options.plugins?.filter(plugin => plugin.schema?.user?.fields?.[key]).at(-1)
    if (override && override.schema!.user.fields[key].input !== false) {
      yield `Set input: false on user field '${key}' in plugin '${override.id}', which overrides the role's input setting.`
    }
  }
}

function warnAboutRoleInput(payload: BasePayload, auth: unknown): void {
  const options = (auth as { options?: Parameters<typeof getAuthTables>[0] } | undefined)?.options
  if (!options) return

  const roleField = getRoleField(payload.config)
  for (const fix of roleInputFixes(options, roleField)) {
    console.warn(
      `\n⚠️  [payload-better-auth] SECURITY: Better Auth accepts client input for the user role field "${roleField}".\n` +
      '   Signed-in users can change their own role and make themselves administrators.\n' +
      `   ${fix}\n` +
      '   Then check who has the admin role.\n'
    )
  }
}

const signsInWithBetterAuth = ({ auth }: SanitizedCollectionConfig) => auth?.strategies?.some(({ name }) => name === 'better-auth')

// A predicate can grant access to the colliding ID without granting blanket access.
// Only report constraints that demonstrably match the synthetic record.
function admits(result: unknown, record: Record<string, unknown>): boolean {
  if (result === true) return true
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false
  return Object.entries(result).every(([key, condition]) => {
    if (key === 'and' && Array.isArray(condition)) return condition.every(part => admits(part, record))
    if (key === 'or' && Array.isArray(condition)) return condition.some(part => admits(part, record))
    return Object.hasOwn(record, key) && condition != null && typeof condition === 'object' &&
      Object.keys(condition).length === 1 && 'equals' in condition && condition.equals === record[key]
  })
}

async function warnAboutOtherAuthCollections(payload: BasePayload, target: SanitizedCollectionConfig) {
  const [id] = madeUpIDs(payload)
  const { access, slug } = target
  for (const source of payload.config.collections.filter(c => c.auth && c.slug !== slug)) {
    const { canHaveRole, user } = madeUpUser(payload, source)
    const people = [user]
    if (canHaveRole) {
      const login = payload.config.custom?.betterAuth?.login
      const required = normalizeRoles(login?.requiredRole)
      for (const role of new Set(['admin', ...required])) people.push(madeUpUser(payload, source, role).user)
      const field = source.flattenedFields.find(field => field.name === getRoleField(payload.config))
      if (login?.requireAllRoles && required.length > 1 &&
          (source.auth?.strategies?.length || field?.type === 'json' || (field && 'hasMany' in field && field.hasMany))) {
        people.push({ ...user, [getRoleField(payload.config)]: required })
      }
    }
    const open: string[] = []
    // Payload checks the admin user's collection before it asks access.admin.
    for (const operation of ['read', 'create', 'update', 'delete', 'readVersions'] as const) {
      if (operation === 'readVersions' && !target.versions) continue
      const record = operation === 'readVersions' ? { id, parent: id } : { id }
      const args = {
        ...(payloadMajor === 4 && { slug }),
        ...(operation !== 'create' && { id }),
        ...((operation === 'create' || operation === 'update') && { data: { name: 'Someone' } }),
      }
      if (operation === 'create' && await ask(payload, access.create, null, args) === true) continue
      for (const person of people) {
        const byID = await ask(payload, access[operation], person, args)
        const list = (operation === 'read' || operation === 'readVersions') && !admits(byID, record)
          ? await ask(payload, access[operation], person, { ...args, id: undefined }) : false
        if (admits(byID, record) || admits(list, record)) {
          open.push(operation)
          break
        }
      }
    }
    if (open.length) {
      console.warn(
        `[payload-better-auth] SECURITY: rules on "${slug}" allow someone signed in to "${source.slug}" to use: ${open.join(', ')}. ` +
        `Pass userSlug: '${slug}' to the role and self-access helpers, or check req.user.collection in your own rules.`
      )
    }
  }
}

/**
 * Payload opens an operation without a rule to every signed-in user. On the users
 * collection that lets anyone make themselves an admin with one request.
 */
async function warnAboutOpenUsers(payload: BasePayload): Promise<void> {
  for (const collection of payload.config.collections.filter(signsInWithBetterAuth)) {
    const { access, slug } = collection
    const { field: role, roleField, user: member } = madeUpUser(payload, collection)
    const [self, other] = madeUpIDs(payload)

    const problems: string[] = []
    const data = { [roleField]: 'admin' }
    const updatesOwn = await ask(payload, access.update, member, { id: self, data })
    const updatesOthers = await ask(payload, access.update, member, { id: other, data })
    const changesRole = role && (!role.access?.update || (await ask(payload, role.access.update, member, {
      id: self, data, siblingData: data, doc: member,
    })))
    if (updatesOwn && changesRole) {
      problems.push(`\`access.update\` lets any signed-in user change \`${roleField}\` on their own account, so anyone can make themselves an admin.`)
    }
    if (updatesOthers === true) problems.push('`access.update` lets any signed-in user change other users.')
    if ((await ask(payload, access.delete, member, { id: other })) === true) {
      problems.push('`access.delete` lets any signed-in user delete other users.')
    }
    // A rule that lets anonymous visitors in is meant for sign-up. The role guard looks after that one.
    if ((await ask(payload, access.create, member, { data })) && !(await ask(payload, access.create, null, { data }))) {
      problems.push('`access.create` lets any signed-in user add users.')
    }

    if (collection.versions) {
      // A version can have the member's ID while its parent is somebody else.
      const args = payloadMajor === 4 ? { slug } : {}
      const list = await ask(payload, access.readVersions, member, args)
      const byID = await ask(payload, access.readVersions, member, { ...args, id: other })
      // On v4 an inherited read receives the parent ID. A direct call with the
      // colliding version ID would falsely flag a closed read on that major.
      const colliding = payloadMajor === 3 && await ask(payload, access.readVersions, member, { id: self })
      const version = { id: self, parent: other }
      if (admits(list, version) || admits(colliding, version) || admits(byID, { id: other, parent: other })) {
        problems.push(`access.readVersions lets a member read other users' versions. Set readVersions: isAdmin({ userSlug: '${slug}' }).`)
      }
    }
    await warnAboutOtherAuthCollections(payload, collection)
    if (problems.length === 0) continue
    console.warn(
      `\n⚠️  [payload-better-auth] SECURITY: the "${slug}" collection is open to every signed-in user.\n` +
      problems.map((problem) => `   ${problem}\n`).join('') +
      '\n   A missing rule lets every signed-in user in. Fix, on that collection:\n' +
      "       import { canUpdateOwnFields, isAdmin } from '@delmaredigital/payload-better-auth'\n" +
      `       access: { create: isAdmin({ userSlug: '${slug}' }), update: canUpdateOwnFields({ userSlug: '${slug}' }), delete: isAdmin({ userSlug: '${slug}' }), ... }\n` +
      '   Then check who has the admin role. Sign-up through Better Auth keeps working.\n'
    )
  }
}

type BetterAuthPlugin = { id?: string; options?: { disableJwtPlugin?: boolean } }

/** The ways besides a session to be signed in on this site as somebody. */
async function possibleStandIns(auth: unknown) {
  const { $context, options } = (auth ?? {}) as {
    $context?: Promise<{ options?: { plugins?: BetterAuthPlugin[] } }>
    options?: { plugins?: BetterAuthPlugin[] }
  }
  // Better Auth's plugins can add others, which only the context lists.
  const plugins = (await $context)?.options?.plugins ?? options?.plugins ?? []
  // Payload accepts a token only as a JWT.
  const tokens = plugins.some(({ id, options }) => id === 'oauth-provider' && !options?.disableJwtPlugin)
  // A key under whichever header the site configured: the plugin only takes note when it signs keys in.
  const headers = Object.assign(new Headers(), { get: () => 'Bearer x', has: () => true })
  const keys = auth ? await isApiKeyRequest(auth, { headers, path: '/get-session' }) : false
  return [...(tokens ? ['oauthToken' as const] : []), ...(keys ? ['apiKey' as const] : [])]
}

/**
 * `req.user.role === 'admin'` is true for an admin's API key and OAuth token too, whatever
 * little those were given. The README and the quick start taught that rule before 0.40.
 * Look for it, however it is written, where it does the most harm.
 */
async function warnAboutOpenTokens(payload: BasePayload, auth: unknown): Promise<void> {
  const standIns = await possibleStandIns(auth)
  const { collections, custom } = payload.config
  const users = collections.find(signsInWithBetterAuth)
  if (standIns.length === 0 || !users) return

  const { options } = auth as { options: Parameters<typeof getAuthTables>[0] }
  const names = Object.entries(getAuthTables(options)).flatMap(([key, { modelName = key }]) => [modelName, `${modelName}s`])
  const managers = normalizeRoles((custom?.betterAuth as { apiKeyRole?: unknown } | undefined)?.apiKeyRole)
  const owners = [...new Set(['admin', ...managers])].map((role) => madeUpUser(payload, users, role))
  const [self, other] = madeUpIDs(payload)

  const open: string[] = []
  for (const { access, slug } of collections.filter((collection) => collection === users || names.includes(collection.slug))) {
    const operations = []
    for (const operation of ['read', 'create', 'update', 'delete'] as const) {
      const lets = async (user: object | null) => {
        for (const id of [other, self]) {
          if (await ask(payload, access[operation], user, { id, ...(/create|update/.test(operation) && { data: {} }) })) return true
        }
        return false
      }
      // What anyone may do without signing in is no secret.
      if (await lets(null)) continue
      const probes = standIns.flatMap((kind) => owners.map(({ user }) => probeWith(user, kind)))
      for (const probe of probes) {
        if (!(await lets(probe))) continue
        operations.push(operation)
        break
      }
    }
    if (operations.length > 0) open.push(`   "${slug}": ${operations.join(', ')}\n`)
  }
  if (open.length === 0) return

  const kinds = standIns.map((kind) => (kind === 'apiKey' ? 'API key' : 'OAuth access token')).join(' or ')
  console.warn(
    `\n⚠️  [payload-better-auth] SECURITY: an admin's ${kinds} can do this without having any permission for it:\n` +
    open.join('') +
    "\n   A rule like `req.user.role === 'admin'` is true for them too, and so is a missing rule. Fix, on these collections:\n" +
    "       import { isAdmin, isSessionUser } from '@delmaredigital/payload-better-auth'\n" +
    "       isAdmin()   or, in a rule of your own:   req.user?.role === 'admin' && isSessionUser(req.user)\n" +
    '   Check your other collections for the same rule. This check only looks at accounts.\n'
  )
}
