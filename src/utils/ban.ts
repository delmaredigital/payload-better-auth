/**
 * Banned people, for sites with Better Auth's admin plugin.
 *
 * Better Auth asks about a ban when someone signs in, and ends their sessions when it bans
 * them itself. API keys and OAuth tokens keep working then, and nothing at all ends when
 * `banned` is set through Payload. So whoever accepts a credential asks here, with the
 * user as the database has them now: a session cookie can hold an older copy.
 */
import type { BasePayload, CollectionSlug } from 'payload'
import { getAuthTables } from 'better-auth/db'

type Options = Parameters<typeof getAuthTables>[0]
type BanFields = { banned: string; banExpires: string }

/** What the fields are called on a Payload user. `undefined` on a site that can't ban anyone. */
export function banFieldsIn(tables: ReturnType<typeof getAuthTables>): BanFields | undefined {
  const { banned, banExpires } = tables.user?.fields ?? {}
  return banned && { banned: banned.fieldName ?? 'banned', banExpires: banExpires?.fieldName ?? 'banExpires' }
}

const known = new WeakMap<object, BanFields | undefined>()

function banFields(auth: unknown): BanFields | undefined {
  const { options } = (auth ?? {}) as { options?: Options }
  if (!options) return undefined
  if (!known.has(options)) known.set(options, banFieldsIn(getAuthTables(options)))
  return known.get(options)
}

/** Better Auth's own rule: a ban can have an end. */
export function hasBan(user: object, { banned, banExpires }: BanFields): boolean {
  const { [banned]: isBanned, [banExpires]: ends } = user as Record<string, unknown>
  return Boolean(isBanned) && !(ends && new Date(ends as string).getTime() < Date.now())
}

/** Is this user, as Payload has them, banned right now? */
export function isBanned(auth: unknown, user: object | null | undefined): boolean {
  const fields = banFields(auth)
  return Boolean(fields && user && hasBan(user, fields))
}

/** Is one of these people banned right now? Looks them up, unless the site can't ban anyone. */
export async function isAnyBanned(payload: BasePayload, auth: unknown, ids: unknown[]): Promise<boolean> {
  const people = ids.filter((id) => id !== undefined && id !== null)
  if (!banFields(auth) || people.length === 0) return false
  const { docs } = await payload.find({
    collection: usersSlug(payload), where: { id: { in: people } }, pagination: false, depth: 0, overrideAccess: true,
  })
  return docs.some((user) => isBanned(auth, user))
}

/** The people behind a session: whose it is, and the administrator who took it over, if any. */
export const peopleBehind = (session: { user?: { id?: unknown } | null; session?: object | null } | null | undefined): unknown[] =>
  [session?.user?.id, (session?.session as { impersonatedBy?: unknown } | null | undefined)?.impersonatedBy]

/** The collection people sign in to with Better Auth. */
export function usersSlug(payload: BasePayload): CollectionSlug {
  const { collections = [], admin } = payload.config ?? {}
  const users = collections.find(({ auth }) => auth?.strategies?.some(({ name }) => name === 'better-auth'))
  return (users?.slug ?? admin?.user ?? 'users') as CollectionSlug
}

/**
 * With Better Auth's `cookieCache`, a session that a ban has ended lives on in the browser's
 * cookie until the cache runs out. Better Auth itself asks the database before it changes a
 * password or email address, makes a key, or acts for an admin. These it doesn't, though
 * they make or change what someone signs in with.
 */
const TRUSTS_THE_COOKIE = /^\/(admin\/oauth2\/.+|oauth2\/((create|update|delete)-client|client\/rotate-secret)|passkey\/(delete|update)-passkey|token)$/

/** Must this request to Better Auth have a session in the database, on a site that can ban people? */
export function needsCurrentSession(auth: unknown, path: string): boolean {
  const { options } = (auth ?? {}) as { options?: Options }
  return Boolean(options?.session?.cookieCache?.enabled && banFields(auth)) && TRUSTS_THE_COOKIE.test(path)
}
