/**
 * Telling a request made with an API key from one made with a session.
 *
 * With `enableSessionForAPIKeys`, Better Auth's api-key plugin answers a request that
 * carries a key with a session of the key's owner. That session looks like any other,
 * so whoever trusts it gives the key everything its owner may do.
 */

type ApiKeyPlugin = {
  id?: string
  hooks?: { before?: Array<{ matcher?: (context: unknown) => unknown }> }
  endpoints?: Record<string, (options: { body: object; context: object }) => Promise<unknown>>
}
type Context = {
  options?: { plugins?: ApiKeyPlugin[] }
  adapter?: { findOne: <T>(query: { model: string; where: { field: string; value: unknown }[] }) => Promise<T | null> }
}

/** Better Auth's api-key plugin, if the site has it, and the context its endpoints need. */
export async function findApiKeyPlugin(auth: unknown): Promise<{ plugin?: ApiKeyPlugin; context?: Context }> {
  const { $context, options } = auth as { $context?: Promise<Context>; options?: Context['options'] }
  // Better Auth's plugins can add others, which only the context lists.
  const context = await $context
  const plugins = context?.options?.plugins ?? options?.plugins ?? []
  return { plugin: plugins.find(({ id }) => id === 'api-key'), context }
}

export type RequestLike = {
  headers: Headers
  /** Better Auth's own path, without its `basePath`. */
  path: string
  method?: string
  request?: Request
  body?: unknown
  query?: Record<string, unknown>
}

/**
 * Will Better Auth treat this request as made with an API key?
 *
 * It asks the api-key plugin itself: its hook matches exactly the requests it swaps the
 * session for, whichever header or `customAPIKeyGetter` the site configured.
 *
 * @returns `undefined` when the auth instance has no api-key plugin to ask
 */
export async function isApiKeyRequest(auth: unknown, request: RequestLike): Promise<boolean | undefined> {
  const { plugin, context } = await findApiKeyPlugin(auth)
  const hooks = plugin?.hooks?.before ?? []
  if (hooks.length === 0) return undefined

  const hookContext = { method: request.request?.method ?? 'GET', query: {}, params: {}, context, ...request }
  return hooks.some(({ matcher }) => {
    try {
      return Boolean(matcher?.(hookContext))
    } catch {
      // A getter we can't run may still have found a key.
      return true
    }
  })
}

const UNKNOWN = Symbol.for('@delmaredigital/payload-better-auth/unknown-scopes')

/** The scopes of a key whose row could not be read: none, as far as anyone checking them can tell. */
export function unknownScopes(): string[] {
  return Object.defineProperty([], UNKNOWN, { value: true })
}

/** Does this empty list mean "not found" rather than "a key without permissions"? */
export function scopesAreUnknown(scopes: unknown): boolean {
  return Array.isArray(scopes) && UNKNOWN in scopes
}
