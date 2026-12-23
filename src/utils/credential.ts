/**
 * What a request was signed in with.
 *
 * Someone who signs in may do what their account may do. An API key or an OAuth access
 * token only stands in for them, and may do what its scopes say. `req.user` is the same
 * account either way, so everything that trusts it asks `isSessionUser` first.
 */

/**
 * Where the scopes of each kind of stand-in are kept on `req.user`. A new kind goes here:
 * the strategy can't stamp a user with one that isn't, and `isSessionUser` reads them all.
 */
const SCOPE_FIELDS = { apiKey: 'apiKeyScopes', oauthToken: 'oauthScopes' } as const

export type Credential = { kind: 'session' } | { kind: keyof typeof SCOPE_FIELDS; scopes: string[] }

/** The properties that tell, later, what this user signed in with. Every user the strategy returns gets them. */
export function credentialFields(credential: Credential): { apiKeyScopes?: string[]; oauthScopes?: string[] } {
  return credential.kind === 'session' ? {} : { [SCOPE_FIELDS[credential.kind]]: credential.scopes }
}

/** The scopes of the API key or token this user signed in with, or `undefined` for the other kinds. */
export function scopesOf(user: unknown, kind: keyof typeof SCOPE_FIELDS): string[] | undefined {
  if (typeof user !== 'object' || user === null) return undefined
  const scopes = (user as Record<string, unknown>)[SCOPE_FIELDS[kind]]
  return scopes === undefined || scopes === null ? undefined : Array.isArray(scopes) ? scopes : []
}

/**
 * Did this person sign in themselves, rather than an API key or an OAuth access token on
 * their behalf?
 *
 * Use it in your own rules: `req.user.role` is the role of the key's or token's owner,
 * not something the key or token was given.
 *
 * @example
 * ```ts
 * update: ({ req }) => req.user?.role === 'editor' && isSessionUser(req.user)
 * ```
 */
export function isSessionUser(user: unknown): boolean {
  if (typeof user !== 'object' || user === null) return false
  return (Object.keys(SCOPE_FIELDS) as Array<keyof typeof SCOPE_FIELDS>).every((kind) => scopesOf(user, kind) === undefined)
}

const probes = new WeakSet<object>()

/** An admin's key or token without any scope, for asking a rule what it would let through. */
export function probeWith<T extends object>(user: T, kind: keyof typeof SCOPE_FIELDS): T {
  const probe = { ...user, ...credentialFields({ kind, scopes: [] }) }
  probes.add(probe)
  return probe
}

/** A rule with `allowTokens: true` lets every one of them in on purpose, so it isn't worth a warning. */
export const isProbe = (user: object): boolean => probes.has(user)

/** Do these scopes (`resource:action`) include a permission? The older create, update and delete each count as write. */
export function scopeSatisfies(scopes: string[], resource: string, action: string): boolean {
  if (scopes.includes(`${resource}:${action}`)) return true
  return action === 'write' && ['create', 'update', 'delete'].some((older) => scopes.includes(`${resource}:${older}`))
}
