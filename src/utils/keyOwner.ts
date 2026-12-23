/** Whose API key is it: a person's, or an organization's? */
import type { BasePayload } from 'payload'
import { usersSlug } from './ban.js'

const organizationConfigs = new WeakMap<object, Map<string, Promise<boolean>>>()

/**
 * Do the keys of this api-key configuration belong to organizations?
 *
 * The plugin doesn't show its configurations, but it answers: asked to make a key for
 * nobody, it refuses before it writes anything, and says whether a user or an organization
 * is missing.
 */
export function belongToOrganizations(auth: unknown, configId: string | null | undefined): Promise<boolean> {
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
