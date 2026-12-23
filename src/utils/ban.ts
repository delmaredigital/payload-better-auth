/**
 * Banned people, for sites with Better Auth's admin plugin.
 *
 * Better Auth asks about a ban when someone signs in, and ends their sessions when it bans
 * them itself. API keys and OAuth tokens keep working then, and nothing at all ends when
 * `banned` is set through Payload. So whoever accepts a credential asks here, with the
 * user as the database has them now: a session cookie can hold an older copy.
 */
import type { BasePayload, CollectionSlug } from 'payload'
import { createAuthMiddleware } from 'better-auth/api'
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

type AuthContext = {
  authCookies: { sessionData: { name: string } }
  options: Options & { plugins?: unknown[] }
}

/**
 * With Better Auth's `cookieCache`, its endpoints believe the copy of the session in the
 * browser's cookie, though a ban has deleted the session. Turn that off for each request
 * to Better Auth that brings such a copy: it reads the session once from the database
 * instead. Only asking for the session still uses the copy, as the cache is there for that.
 *
 * It is a hook, as every request to Better Auth passes those, on whichever route the site
 * serves it, and calls to `auth.api` too.
 */
export function readSessionsOfBannable(auth: unknown): void {
  const { $context } = (auth ?? {}) as { $context?: Promise<AuthContext> }
  // A context that can't be made fails the first request that needs it, with its own message.
  void $context?.then(({ authCookies, options }) => {
    if (!options.session?.cookieCache?.enabled || !banFields({ options })) return
    const hook = {
      matcher: ({ headers, path }: { headers?: Headers; path?: string }) =>
        path !== '/get-session' && Boolean(headers?.get('cookie')?.includes(authCookies.sessionData.name)),
      handler: createAuthMiddleware(async () => ({
        context: { context: { options: { session: { cookieCache: { enabled: false } } } } },
      })),
    }
    options.plugins = [...(options.plugins ?? []), { id: 'payload-better-auth', hooks: { before: [hook] } }]
  }, () => {})
}
