import { expect, it } from 'vitest'
import { startSite } from './site.js'

type Context = { headers?: Headers; path?: string; request?: Request }
const fromHeader = ({ headers }: Context) => headers?.get('x-site-key') ?? null

// Better Auth reads the session with another path and without the request, so these
// recognize the key only there. Its owner then looked like someone who had signed in.
const getters = {
  path: (context: Context) => context.path === '/get-session' ? fromHeader(context) : null,
  request: (context: Context) => context.request ? null : fromHeader(context),
}

it.each(Object.entries(getters))('a key that a getter finds by the %s cannot manage keys', async (_, customAPIKeyGetter) => {
  const site = await startSite('serial', {
    apiKeyConfigs: { enableSessionForAPIKeys: true, rateLimit: { enabled: false }, customAPIKeyGetter: customAPIKeyGetter as never },
  })
  const admin = site.browser()
  const { id } = await admin.signUp('admin')
  const { api } = (site.payload as unknown as { betterAuth: { api: { createApiKey: (args: object) => Promise<{ id: string; key: string }> } } }).betterAuth
  const made = await api.createApiKey({ body: { name: 'limited', userId: String(id), permissions: { notes: ['read'] } } })
  const headers = { 'x-site-key': made.key }

  for (const [path, body] of [
    ['create', { name: 'bigger', permissions: { notes: ['read', 'write'] } }],
    ['update', { keyId: made.id, name: 'renamed' }],
    ['delete', { keyId: made.id }],
  ] as const) {
    expect([401, 403], path).toContain((await site.browser().fetch(`/auth/api-key/${path}`, { headers, body })).status)
  }
  expect([401, 403]).toContain((await site.browser().fetch('/auth/api-key/list', { headers })).status)
  const { docs } = await site.payload.find({ collection: 'apikeys', overrideAccess: true })
  expect(docs).toEqual([expect.objectContaining({ name: 'limited' })])

  // The same person, signed in, still can.
  expect((await admin.fetch('/auth/api-key/create', { body: { name: 'mine' } })).status).toBe(200)
})
