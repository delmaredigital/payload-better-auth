/**
 * Who stands behind an API key or an OAuth access token, and may they still use the site?
 *
 * Better Auth asks about a ban when someone signs in, and ends their sessions when an
 * administrator bans them. Keys and tokens keep working, so whoever accepts one asks here.
 */
import type { BasePayload, CollectionSlug } from 'payload'
import { getAuthTables } from 'better-auth/db'

/** Is this user banned right now? The rule of Better Auth's admin plugin: a ban can have an end. */
export function isBanned(user: unknown, auth?: unknown): boolean {
  if (typeof user !== 'object' || user === null) return false
  const { banned = 'banned', banExpires = 'banExpires' } = banFields(auth)
  const { [banned]: isBanned, [banExpires]: ends } = user as Record<string, unknown>
  return Boolean(isBanned) && !(ends && new Date(ends as string).getTime() < Date.now())
}

/** A site can store both fields under names of its own. */
function banFields(auth: unknown): { banned?: string; banExpires?: string } {
  const { options } = (auth ?? {}) as { options?: Parameters<typeof getAuthTables>[0] }
  if (!options) return {}
  const { fields = {} } = getAuthTables(options).user ?? {}
  return { banned: fields.banned?.fieldName, banExpires: fields.banExpires?.fieldName }
}

/** The collection people sign in to with Better Auth. */
export function usersSlug(payload: BasePayload): CollectionSlug {
  const { collections = [], admin } = payload.config ?? {}
  const users = collections.find(({ auth }) => auth?.strategies?.some(({ name }) => name === 'better-auth'))
  return (users?.slug ?? admin?.user ?? 'users') as CollectionSlug
}

const organizationConfigs = new WeakMap<object, Map<string, Promise<boolean>>>()

/**
 * Do the keys of this api-key configuration belong to organizations?
 *
 * The plugin doesn't show its configurations, but it answers: asked to make a key for
 * nobody, it refuses before it writes anything, and says whether a user or an organization
 * is missing.
 */
function belongToOrganizations(auth: unknown, configId: string | null | undefined): Promise<boolean> {
  type Api = { createApiKey?: (options: { body: { configId?: string } }) => Promise<unknown> }
  const known = organizationConfigs.get(auth as object) ?? new Map<string, Promise<boolean>>()
  organizationConfigs.set(auth as object, known)
  const id = configId || 'default'
  const answer = known.get(id) ?? Promise.resolve()
    .then(() => (auth as { api: Api }).api.createApiKey?.({ body: configId ? { configId } : {} }))
    .then(() => false, (error: { body?: { code?: string } }) => error?.body?.code === 'ORGANIZATION_ID_REQUIRED')
  known.set(id, answer)
  return answer
}

/**
 * The person an API key belongs to.
 *
 * @returns `undefined` for a key of an organization, `null` when the person is gone
 */
export async function personOfKey(
  payload: BasePayload,
  auth: unknown,
  { configId, referenceId }: { configId?: string | null; referenceId?: unknown }
): Promise<Record<string, unknown> | null | undefined> {
  if (await belongToOrganizations(auth, configId)) return undefined
  if (referenceId === undefined || referenceId === null) return null
  const { docs } = await payload.find({
    collection: usersSlug(payload), where: { id: { equals: referenceId } }, limit: 1, depth: 0, overrideAccess: true,
  })
  return (docs[0] as unknown as Record<string, unknown>) ?? null
}
