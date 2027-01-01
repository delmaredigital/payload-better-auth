import { admin } from 'better-auth/plugins'
import type { apiKey } from '@better-auth/api-key'
import type { PayloadWithAuth } from '../../src/index.js'
import { startSite } from './site.js'

describe.each([false, true])('HTTP rules with a direct mount = %s', directHandler => {
  it('checks key management over HTTP and leaves server calls alone', async () => {
    const site = await startSite('serial', { directHandler, oneCall: 'existing' })
    try {
      const manager = site.browser()
      await manager.signUp('admin')
      const member = site.browser()
      const user = await member.signUp('member')
      for (const [path, body] of [['list'], ['create', { name: 'reader' }], ['update', { keyId: '1' }], ['delete', { keyId: '1' }]] as const) {
        const result = await member.fetch('/auth/api-key/' + path, { body })
        expect(result.status).toBe(403)
        expect(result.json).toEqual({ message: 'Forbidden: insufficient permissions to manage API keys', error: 'Forbidden: insufficient permissions to manage API keys' })
        expect(result.headers.getSetCookie()).toEqual([])
      }
      const auth = (site.payload as PayloadWithAuth<{ plugins: [ReturnType<typeof apiKey>] }>).betterAuth
      const permissionRequest = await manager.fetch('/auth/api-key/create', { body: { name: 'client', permissions: { notes: ['read'] } } })
      expect(permissionRequest.status).toBe(directHandler ? 400 : 200)
      expect(await auth.api.createApiKey({ body: { name: 'server', userId: user.id } })).toHaveProperty('key')
    } finally { await site.payload.destroy() }
  })

  it('accounts for a header key across Payload authentication and the Better Auth handler', async () => {
    const site = await startSite('serial', { oneCall: 'existing', directHandler })
    try {
      const manager = site.browser()
      await manager.signUp('manager')
      const { json: { id, key } } = await manager.fetch('/auth/api-key/create', { body: { name: 'reader' } })
      await site.payload.update({ collection: 'apikeys', id, data: { remaining: 5 }, overrideAccess: true })
      const read = await site.browser().fetch('/auth/get-session', { headers: { 'x-api-key': key } })
      expect(read.json.user.email).toBe('manager@example.test')
      // Payload runs its authentication strategy before the route. The standalone
      // handler has only Better Auth's own key validation.
      expect((await site.payload.findByID({ collection: 'apikeys', id, overrideAccess: true })).remaining).toBe(directHandler ? 4 : 3)
    } finally { await site.payload.destroy() }
  })

  it('recognizes a request-dependent getter and charges one use for the HTTP session', async () => {
    const site = await startSite('serial', {
      directHandler, oneCall: 'existing', plugins: [admin()],
      apiKeyConfigs: { enableSessionForAPIKeys: true, rateLimit: { enabled: false },
        customAPIKeyGetter: ctx => ctx.body?.credential ?? (ctx.request ? new URL(ctx.request.url).searchParams.get('access_key') : null) },
    })
    try {
      const manager = site.browser()
      await manager.signUp('manager')
      const { json: { id, key } } = await manager.fetch('/auth/api-key/create', { body: { name: 'reader' } })
      await site.payload.update({ collection: 'apikeys', id, data: { remaining: 5 }, overrideAccess: true })
      const remaining = async () => (await site.payload.findByID({ collection: 'apikeys', id, overrideAccess: true })).remaining
      const read = await manager.fetch('/auth/get-session?access_key=' + key)
      expect(read.json.user.email).toBe('manager@example.test')
      expect(await remaining()).toBe(4)
      expect((await manager.fetch('/auth/list-sessions?access_key=' + key)).status).toBe(403)
      expect(await remaining()).toBe(4)
      const denied = await site.browser().fetch('/auth/api-key/create', { body: { name: 'ignored', credential: key } })
      expect(denied.status).toBe(403)
      expect(denied.json.message).toBe('Forbidden: API keys cannot be used here. Sign in instead.')
    } finally { await site.payload.destroy() }
  })
})
