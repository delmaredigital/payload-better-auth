import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { apiKey } from '@better-auth/api-key'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { APIError } from 'better-auth/api'
import type { Config, Endpoint, PayloadRequest } from 'payload'
import { createBetterAuthPlugin } from '../../src/plugin/index.js'

/**
 * The plugin's api-key endpoints (`/api-key/list|create|update|delete`) check the
 * caller's session before doing anything. That check is read-only authorization:
 * the Response the client receives comes from Better Auth's own handler (or from
 * handleApiKeyCreate's JSON body), never from the guard, so any Set-Cookie Better
 * Auth attaches to the guard's getSession() is dropped on the floor. The guard
 * must therefore not refresh the session — otherwise the database expiry moves
 * while the browser's cookie does not. Better Auth's downstream handler runs its
 * own getSessionFromCtx and refreshes with cookies that DO reach the client.
 */

function makeConfig(): Config {
  return {
    collections: [{ slug: 'users', auth: { disableLocalStrategy: true }, fields: [] }],
    routes: { api: '/api', admin: '/admin' },
  } as unknown as Config
}

async function setup(getSession: ReturnType<typeof vi.fn>, admin?: Parameters<typeof createBetterAuthPlugin>[0]['admin'], plugins: BetterAuthOptions['plugins'] = []) {
  const createApiKey = vi.fn(async () => ({
    id: 'k1',
    key: 'sk_test_value',
    name: 'ci',
    userId: 'u1',
    expiresAt: null,
    createdAt: new Date(),
    metadata: null,
  }))
  const handler = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
  const context = await betterAuth({ baseURL: 'https://example.com', plugins }).$context
  const auth = {
    options: { baseURL: 'https://example.com' },
    $context: Promise.resolve(context),
    api: { getSession, createApiKey },
    handler,
  }
  const plugin = createBetterAuthPlugin({ createAuth: () => auth, admin })
  const config = plugin(makeConfig())
  const payload = {
    config,
    findByID: vi.fn(async () => ({ id: 'u1', role: 'admin' })),
  } as Record<string, unknown>
  await config.onInit?.(payload as never)
  return { config, payload, createApiKey, handler, context }
}

function authEndpoint(config: Config, method: Endpoint['method']): Endpoint {
  const ep = (config.endpoints ?? []).find((e) => e.method === method && e.path.startsWith('/auth'))
  if (!ep) throw new Error(`no ${method} auth endpoint registered`)
  return ep
}

function request(
  payload: unknown,
  method: string,
  pathname: string,
  data?: Record<string, unknown>
): PayloadRequest {
  return {
    method,
    pathname,
    url: `https://example.com${pathname}`,
    headers: new Headers({ origin: 'https://example.com', cookie: 'better-auth.session_token=abc', host: 'example.com' }),
    payload,
    data,
  } as unknown as PayloadRequest
}

const session = () => vi.fn(async () => ({ user: { id: 'u1' }, session: { id: 's1', userId: 'u1' } }))

describe('api-key endpoint guard — session reads are refresh-free', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    errorSpy.mockRestore()
  })

  it.each(['create', 'update', 'delete', 'list'])('requires a stored sign-in session for %s', async op => {
    const getSession = vi.fn(async () => ({ user: { id: 'u1' }, session: { id: 'k1', token: 'synthetic-key-token' } }))
    const site = await setup(getSession, undefined, [apiKey({
      enableSessionForAPIKeys: true,
      customAPIKeyGetter: ctx => ctx.request && ctx.path === '/get-session' ? ctx.headers?.get('x-site-key') ?? null : null,
    })])
    vi.spyOn(site.context.internalAdapter, 'findSession').mockResolvedValue(null)
    const method = op === 'list' ? 'get' : 'post'
    const response = await authEndpoint(site.config, method).handler(request(site.payload, method.toUpperCase(), '/api/auth/api-key/' + op, {}))
    expect(response.status).toBe(403)
    expect((await response.json()).message).toBe('Forbidden: API keys cannot be used here. Sign in instead.')
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(site.handler).not.toHaveBeenCalled()
    expect(site.createApiKey).not.toHaveBeenCalled()
  })

  it('the list guard reads the session with disableRefresh and then forwards to Better Auth', async () => {
    const getSession = session()
    const { config, payload, handler } = await setup(getSession)

    const res = await authEndpoint(config, 'get').handler(
      request(payload, 'GET', '/api/auth/api-key/list')
    )

    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledWith(
      expect.objectContaining({ query: { disableCookieCache: true, disableRefresh: true } })
    )
  })

  it('creates the key for the guarded user with a single refresh-free session read', async () => {
    const getSession = session()
    const { config, payload, createApiKey } = await setup(getSession)

    const res = await authEndpoint(config, 'post').handler(
      request(payload, 'POST', '/api/auth/api-key/create', { name: 'ci' })
    )

    expect(res.status).toBe(200)
    expect(createApiKey).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledTimes(1)
    for (const [args] of getSession.mock.calls) {
      expect(args).toMatchObject({ query: { disableCookieCache: true, disableRefresh: true } })
    }
  })

  it('passes on why Better Auth refused a key, as its client reads it', async () => {
    const { config, payload, createApiKey } = await setup(session())
    const create = async () => {
      const response = await authEndpoint(config, 'post').handler(request(payload, 'POST', '/api/auth/api-key/create', { name: 'ci' }))
      return [response.status, await response.json()]
    }
    createApiKey.mockRejectedValueOnce(new APIError('BAD_REQUEST', { code: 'INVALID_NAME_LENGTH', message: 'Too long' }))
    expect(await create()).toEqual([400, { code: 'INVALID_NAME_LENGTH', message: 'Too long', error: 'Too long' }])
  })

  it.each([
    ['a database error', Object.assign(new Error('Failed query: insert into "apikeys" values ($1)\nparams: the-hashed-key'), { code: '23505' })],
    // Others have errors with a status too, and some of theirs name fields and values
    ['an error of something else', Object.assign(new Error('the-hashed-key'), { status: 400, statusCode: 400 })],
    ['nothing at all', undefined],
  ])('keeps %s on the server', async (_, error) => {
    const { config, payload, createApiKey } = await setup(session())
    createApiKey.mockRejectedValueOnce(error)
    const response = await authEndpoint(config, 'post').handler(request(payload, 'POST', '/api/auth/api-key/create', { name: 'ci' }))
    const sentence = 'The API key could not be created. Please try again.'
    expect([response.status, await response.json()]).toEqual([500, { message: sentence, error: sentence }])
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('API key'), error)
  })

  it('says why to people who may not manage keys, as the client reads it', async () => {
    const list = async ({ config, payload }: { config: Config; payload: object }) => {
      const response = await authEndpoint(config, 'get').handler(request(payload, 'GET', '/api/auth/api-key/list'))
      return [response.status, await response.json()]
    }
    expect(await list(await setup(vi.fn(async () => null)))).toEqual([401, { message: 'Unauthorized', error: 'Unauthorized' }])
    const member = await setup(session())
    ;(member.payload.findByID as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'u1', role: 'user' })
    const reason = 'Forbidden: insufficient permissions to manage API keys'
    expect(await list(member)).toEqual([403, { message: reason, error: reason }])
  })

  it('keeps the inherited and explicit key policies local to each separate setup', async () => {
    const requiredRole = ['admin', 'security']
    const login = { requiredRole, requireAllRoles: true }
    const inherited = await setup(session(), { login })
    const explicit = await setup(session(), { login, apiKey: { requiredRole } })
    const empty = await setup(session(), { login: { ...login, requiredRole: [] } })
    for (const [site, allowed] of [[inherited, false], [explicit, true], [empty, false]] as const) {
      const response = await authEndpoint(site.config, 'get').handler(request(site.payload, 'GET', '/api/auth/api-key/list'))
      expect(response.status).toBe(allowed ? 200 : 403)
    }
  })

  it('still rejects an unauthenticated caller before anything reaches Better Auth', async () => {
    const getSession = vi.fn(async () => null)
    const { config, payload, handler, createApiKey } = await setup(getSession)

    const res = await authEndpoint(config, 'get').handler(
      request(payload, 'GET', '/api/auth/api-key/list')
    )

    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
    expect(createApiKey).not.toHaveBeenCalled()
  })
})
