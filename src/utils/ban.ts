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
 * With Better Auth's `cookieCache`, the browser's cookie holds a copy of the session, which
 * goes on after a ban has deleted the session. Without that cookie Better Auth asks the
 * database, as it does without the cache. So on a site that can ban people, take it out.
 */
export async function withoutCachedSession(auth: unknown, headers: Headers): Promise<Headers> {
  const { $context, options } = (auth ?? {}) as { $context?: Promise<{ authCookies: { sessionData: { name: string } } }>; options?: Options }
  const cookies = headers.get('cookie')
  if (!cookies || !$context || !options?.session?.cookieCache?.enabled || !banFields(auth)) return headers

  const { name } = (await $context).authCookies.sessionData
  // Not parsed and written again: Better Auth has two parsers, which don't agree on which of
  // two cookies with one name counts. Both take names this way, and the rest stays as it was.
  const kept = cookies.split(';').filter((cookie) => {
    const cookieName = cookie.split('=')[0].trim()
    // A long one comes in parts: `name.0`, `name.1`.
    return cookieName !== name && !cookieName.startsWith(`${name}.`)
  })
  const changed = new Headers(headers)
  changed.set('cookie', kept.join(';').trim())
  return changed
}
