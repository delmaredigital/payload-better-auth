/** Whose API key is it: a person's, or an organization's? */
import type { BasePayload } from 'payload'
import { findApiKeyPlugin } from './apiKeyRequest.js'
import { usersSlug } from './ban.js'

/** `unknown`: the api-key plugin gave no clear answer. Whoever asks must then assume the worst. */
export type KeyOwner = 'person' | 'organization' | 'unknown'

export type OwnedKey = { id?: unknown; configId?: string | null; referenceId?: unknown }

const known = new WeakMap<object, Map<string, KeyOwner>>()

/**
 * Does this key belong to a person or to an organization? Its row names an id only; which
 * of the two it is, depends on the api-key configuration that made it.
 *
 * The plugin doesn't show its configurations, but it answers. Asked to make a key for
 * nobody, it refuses before it writes anything, and says whether a person or an organization
 * is missing. For a `configId` that no configuration has any more, it silently answers for
 * the default one. So it is also asked to change nothing about this key, which it refuses
 * with another error when the key's configuration is gone. Its endpoints are called
 * directly, because hooks of the site could refuse for reasons of their own.
 */
export async function ownerOfKey(auth: unknown, { id, configId, referenceId }: OwnedKey): Promise<KeyOwner> {
  if (!auth) return 'unknown'
  const answers = known.get(auth as object) ?? new Map<string, KeyOwner>()
  known.set(auth as object, answers)
  const config = configId || 'default'
  const answer = answers.get(config)
  if (answer) return answer

  const { plugin, context } = await findApiKeyPlugin(auth)
  const refusal = async (endpoint: 'createApiKey' | 'updateApiKey', body: object): Promise<string | undefined> => {
    try {
      await plugin?.endpoints?.[endpoint]?.({ body, context: { ...context, session: null } })
    } catch (error) {
      return (error as { body?: { code?: string } } | undefined)?.body?.code
    }
  }

  // `refillAmount` without an interval is refused too, should it ever get past the owner.
  const missing = await refusal('createApiKey', { configId: config, refillAmount: 1 })
  const owner = missing === 'ORGANIZATION_ID_REQUIRED' ? 'organization' : missing === 'UNAUTHORIZED_SESSION' ? 'person' : 'unknown'
  if (owner === 'unknown') return owner
  if (config !== 'default') {
    const found = await refusal('updateApiKey', { configId: config, keyId: String(id), userId: String(referenceId) })
    const registered = found === 'NO_VALUES_TO_UPDATE' ||
      (owner === 'organization' && (found === 'USER_NOT_MEMBER_OF_ORGANIZATION' || found === 'INSUFFICIENT_API_KEY_PERMISSIONS'))
    if (!registered) return 'unknown'
  }
  answers.set(config, owner)
  return owner
}

/**
 * Better Auth signs a key in as a person. Is it really theirs? When the key's configuration
 * is gone, it may have been an organization's, with the same id as this person.
 *
 * The session has the id of the key. One that only secondary storage has is not checked.
 */
export async function isPersonsKey(auth: unknown, session: { session?: object | null } | null | undefined): Promise<boolean> {
  const id = (session?.session as { id?: unknown } | null | undefined)?.id
  if (id === undefined || id === null) return true
  const { context } = await findApiKeyPlugin(auth)
  const key = await context?.adapter?.findOne<OwnedKey>({ model: 'apikey', where: [{ field: 'id', value: id }] })
  return !key || (await ownerOfKey(auth, key)) === 'person'
}

/**
 * The person an API key belongs to.
 *
 * @returns `undefined` for a key of an organization, `null` when the person is gone or
 * nobody can say whose key it is
 */
export async function personOfKey(payload: BasePayload, auth: unknown, key: OwnedKey): Promise<Record<string, unknown> | null | undefined> {
  const owner = await ownerOfKey(auth, key)
  if (owner === 'organization') return undefined
  const { referenceId } = key
  if (owner === 'unknown' || referenceId === undefined || referenceId === null) return null
  const { docs } = await payload.find({
    collection: usersSlug(payload), where: { id: { equals: referenceId } }, limit: 1, depth: 0, overrideAccess: true,
  })
  return (docs[0] as unknown as Record<string, unknown>) ?? null
}
