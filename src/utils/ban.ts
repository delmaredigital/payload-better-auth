/**
 * Banned people, for sites with Better Auth's admin plugin.
 *
 * Better Auth asks about a ban when someone signs in, and ends their sessions when it bans
 * them itself. API keys and OAuth tokens keep working then, and nothing at all ends when
 * `banned` is set through Payload. So whoever accepts a credential asks here, with the
 * user as the database has them now: a session cookie can hold an older copy.
 */
import type { BasePayload, CollectionSlug } from 'payload'
import { collectionSlug } from './collectionSlug.js'
import { getAuthTables } from 'better-auth/db'

type Options = Parameters<typeof getAuthTables>[0]
type BanFields = { banned: string; banExpires: string }

const known = new WeakMap<object, BanFields | undefined>()

/** What the fields are called on a Payload user. `undefined` on a site that can't ban anyone. */
function banFields(auth: unknown): BanFields | undefined {
  const { options } = (auth ?? {}) as { options?: Options }
  if (!options) return undefined
  if (!known.has(options)) {
    const { banned, banExpires } = getAuthTables(options).user?.fields ?? {}
    known.set(options, banned && { banned: banned.fieldName ?? 'banned', banExpires: banExpires?.fieldName ?? 'banExpires' })
  }
  return known.get(options)
}

/** Is this user, as Payload has them, banned right now? Better Auth's own rule: a ban can have an end. */
export function isBanned(auth: unknown, user: object | null | undefined): boolean {
  const fields = banFields(auth)
  if (!fields || !user) return false
  const { [fields.banned]: banned, [fields.banExpires]: ends } = user as Record<string, unknown>
  return Boolean(banned) && !(ends && new Date(ends as string).getTime() < Date.now())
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
  return (users?.slug ?? admin?.user ?? collectionSlug(payload.config, 'user')) as CollectionSlug
}

type SessionReader = {
  $context: Promise<{ authCookies: Record<'sessionToken' | 'sessionData', { name: string }> }>
  api: { getSession: (args: { headers: Headers; query: { disableRefresh: true }; request?: Request; asResponse?: false }) => Promise<Parameters<typeof peopleBehind>[0]> }
}

/**
 * The headers of a request to Better Auth, without the session if that is a banned
 * person's. Better Auth itself doesn't ask about a ban after someone has signed in. This
 * way it answers as it does to anyone who isn't signed in, so they can sign in as someone
 * else, and the session goes on when the ban ends.
 *
 * It asks for the session as Better Auth will see it, from the cookie cache if there is one.
 */
export async function withoutBannedSession(payload: BasePayload, auth: unknown, headers: Headers, request?: Request): Promise<Headers> {
  if (!banFields(auth) || !(headers.has('cookie') || headers.has('authorization'))) return headers
  const { $context, api } = auth as SessionReader
  const session = await api.getSession({ headers, query: { disableRefresh: true }, ...(request && { request, asResponse: false }) })
  if (!(await isAnyBanned(payload, auth, peopleBehind(session)))) return headers

  const { sessionData, sessionToken } = (await $context).authCookies
  const changed = new Headers(headers)
  // Better Auth's `bearer()` plugin takes a session from here.
  changed.delete('authorization')
  // Not parsed and written again: Better Auth has two parsers, which don't agree on which of
  // two cookies with one name counts. Both take names this way, and the rest stays as it was.
  const kept = (headers.get('cookie') ?? '').split(';').filter((cookie) => {
    const name = cookie.split('=')[0].trim()
    // A long cache comes in parts: `name.0`, `name.1`.
    return name !== sessionToken.name && name !== sessionData.name && !name.startsWith(`${sessionData.name}.`)
  })
  changed.set('cookie', kept.join(';').trim())
  return changed
}
