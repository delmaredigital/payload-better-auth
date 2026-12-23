/**
 * An app with someone's consent to some scopes: it does that, and nothing else its owner
 * could do. The whole flow, from consent to requests to Payload's API.
 */
import { admin as adminPlugin, bearer } from 'better-auth/plugins'
import type { Access } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { allowSessionOrPermission, getServerSession, hasRole, isAdminOrSelf, requirePermission } from '../../src/index.js'
import { oauthPlugins, registerApp } from './oauthApp.js'
import { ORIGIN, PASSWORD, startSite, type Browser, type IDType } from './site.js'

type Site = Awaited<ReturnType<typeof startSite>>

describe.each(['serial', 'uuid'] as IDType[])('OAuth access tokens with %s ids', (idType) => {
  let site: Site
  let admin: Browser
  let member: Browser
  let adminUser: { id: string; email: string }
  let memberUser: { id: string; email: string }
  let app: Awaited<ReturnType<typeof registerApp>>
  let reader: string
  let writer: string
  let membersToken: string
  const as = (token: string) => ({ authorization: `Bearer ${token}` })
  const stranger = () => site.browser()
  const count = async (collection: string, where = {}) => (await site.payload.count({ collection, where, overrideAccess: true })).totalDocs

  /** What a site does for an app that was registered before it had `clientRegistrationDefaultResources`. */
  const link = (client_id: string) => {
    const api = site.payload.betterAuth.api as unknown as { adminLinkClientResource: (args: object) => Promise<unknown> }
    return api.adminLinkClientResource({ params: { identifier: ORIGIN, client_id }, headers: new Headers({ cookie: admin.cookie }) })
  }

  beforeAll(async () => {
    site = await startSite(idType, {
      plugins: [adminPlugin(), bearer(), ...oauthPlugins()],
      latePlugins: [(config) => ({
        ...config,
        collections: [...config.collections!, {
          slug: 'pages',
          access: {
            read: requirePermission('notes', 'read'),
            create: requirePermission('notes', 'write'),
            update: hasRole(['admin'], { allowTokens: 'notes:write' }),
            delete: allowSessionOrPermission('notes', 'write'),
          },
          fields: [{ name: 'title', type: 'text' }],
        }],
      })],
    })
    // The strategy gets the signing keys over the network.
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input)
      const { json } = await site.browser().fetch(pathname.replace('/api', ''))
      return Response.json(json)
    })
    ;[admin, member] = [site.browser(), site.browser()]
    adminUser = await admin.signUp('admin')
    memberUser = await member.signUp('member')
    app = await registerApp(admin)
    reader = (await app.connect(admin, ['openid', 'email', 'notes:read'])).access_token
    writer = (await app.connect(admin, ['notes:read', 'notes:write'])).access_token
    membersToken = (await app.connect(member, ['notes:read', 'notes:write', 'users:write'])).access_token
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    await site?.payload.destroy()
  })

  it('open what their scopes name', async () => {
    const { user } = await site.payload.auth({ headers: new Headers(as(reader)) })
    expect(user).toMatchObject({ email: adminUser.email, oauthScopes: ['openid', 'email', 'notes:read'] })
    expect((await stranger().fetch('/notes', { headers: as(reader) })).status).toBe(200)
    expect((await stranger().fetch('/notes', { headers: as(reader), body: { title: 'no' } })).status).toBe(403)
    expect((await stranger().fetch('/notes', { headers: as(writer), body: { title: 'yes' } })).status).toBe(201)
    expect((await stranger().fetch('/notes', { headers: as(membersToken), body: { title: 'yes' } })).status).toBe(201)
  })

  it('open a rule made for API keys only for those who may make keys', async () => {
    const create = (token: string) => stranger().fetch('/pages', { headers: as(token), body: { title: 'x' } })
    expect((await create(reader)).status).toBe(403)
    expect((await create(membersToken)).status).toBe(403)
    const { status, json } = await create(writer)
    expect(status).toBe(201)
    const change = (token: string) => stranger().fetch(`/pages/${json.doc.id}`, { method: 'PATCH', headers: as(token), body: { title: 'y' } })
    expect([(await change(reader)).status, (await change(membersToken)).status, (await change(writer)).status]).toEqual([403, 403, 200])
  })

  it.each(['sessions', 'accounts', 'apikeys', 'members', 'users', 'oauthClients'])('do not read %s', async (slug) => {
    for (const token of [reader, writer, membersToken]) expect((await stranger().fetch(`/${slug}`, { headers: as(token) })).status).toBe(403)
  })

  it('change no users, whoever they are', async () => {
    const users = await count('users')
    for (const token of [reader, writer, membersToken]) {
      expect((await stranger().fetch('/users', { headers: as(token), body: { email: 'made@example.test', role: 'admin' } })).status).toBe(403)
      for (const id of [adminUser.id, memberUser.id]) {
        for (const body of [{ role: 'admin' }, { email: 'taken@example.test' }, { name: 'Changed' }]) {
          expect((await stranger().fetch(`/users/${id}`, { method: 'PATCH', headers: as(token), body })).status).toBe(403)
        }
        expect((await stranger().fetch(`/users/${id}`, { method: 'DELETE', headers: as(token) })).status).toBe(403)
      }
    }
    expect(await count('users')).toBe(users)
    expect(await count('users', { role: { equals: 'admin' } })).toBe(1)
  })

  it.each([
    ['GET', '/list-sessions'], ['GET', '/token'], ['GET', '/admin/list-users'], ['GET', '/api-key/list'], ['GET', '/organization/list'],
    ['GET', '/oauth2/get-clients'], ['POST', '/api-key/create'], ['POST', '/update-user'], ['POST', '/admin/set-role'],
    ['POST', '/oauth2/create-client'], ['POST', '/organization/create'], ['POST', '/two-factor/enable'], ['POST', '/delete-user'],
  ])('are no session to Better Auth: %s %s', async (method, path) => {
    const body = { name: 'x', slug: 'x', userId: memberUser.id, role: 'admin', password: 'x', redirect_uris: ['https://x.test/cb'] }
    const response = await stranger().fetch(`/auth${path}`, { headers: as(writer), method, body: method === 'POST' ? body : undefined })
    expect([401, 403]).toContain(response.status)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('are no session to server code either', async () => {
    expect(await getServerSession(site.payload, new Headers(as(writer)))).toBeNull()
    expect((await stranger().fetch('/auth/get-session', { headers: as(writer) })).json).toBeNull()
  })

  it('keep working where OAuth itself uses them', async () => {
    const ask = async (path: string, token: string) => stranger().fetch(`/auth/oauth2/${path}`, { form: { token, ...app.credentials } })
    expect((await stranger().fetch('/auth/oauth2/userinfo', { headers: as(reader) })).json).toMatchObject({ sub: String(adminUser.id), email: adminUser.email })
    expect((await ask('introspect', reader)).json).toMatchObject({ active: true, scope: 'openid email notes:read' })

    const { refresh_token } = await app.connect(member, ['openid', 'offline_access', 'notes:read'])
    const refresh = () => stranger().fetch('/auth/oauth2/token', { form: { grant_type: 'refresh_token', refresh_token: refresh_token!, resource: ORIGIN, ...app.credentials } })
    const { json } = await refresh()
    expect((await stranger().fetch('/notes', { headers: as(json.access_token) })).status).toBe(200)
    expect((await ask('revoke', json.refresh_token)).status).toBe(200)
    expect((await stranger().fetch('/auth/oauth2/token', {
      form: { grant_type: 'refresh_token', refresh_token: json.refresh_token, resource: ORIGIN, ...app.credentials },
    })).status).toBe(400)
  })

  it('from a client for itself belong to nobody, whatever it is called', async () => {
    const machine = await registerApp(admin)
    await site.payload.update({
      collection: 'oauthClients', where: { clientId: { equals: machine.credentials.client_id } },
      data: { clientId: String(adminUser.id), clientCredentialsScopes: ['notes:read'] }, overrideAccess: true,
    })
    await link(String(adminUser.id))
    const { json } = await stranger().fetch('/auth/oauth2/token', {
      form: { grant_type: 'client_credentials', scope: 'notes:read', resource: ORIGIN, ...machine.credentials, client_id: String(adminUser.id) },
    })
    expect(json).toEqual(expect.objectContaining({ access_token: expect.any(String) }))
    expect((await site.payload.auth({ headers: new Headers(as(json.access_token)) })).user).toBeNull()
  })

  it('stop with a ban of their owner, and work again when that ends', async () => {
    const ban = (data: object) => site.payload.update({ collection: 'users', id: memberUser.id, data, overrideAccess: true })
    const read = async () => (await stranger().fetch('/notes', { headers: as(membersToken) })).status
    await ban({ banned: true })
    expect(await read()).toBe(403)
    expect((await site.payload.auth({ headers: new Headers(as(membersToken)) })).user).toBeNull()
    await ban({ banned: true, banExpires: new Date(Date.now() - 1e4).toISOString() })
    expect(await read()).toBe(200)
    await ban({ banned: false, banExpires: null })
    // The ban ended their session as well. Better Auth clears the old cookie when it sees it.
    await member.fetch('/auth/get-session')
    expect((await member.fetch('/auth/sign-in/email', { body: { email: memberUser.email, password: PASSWORD } })).status).toBe(200)
  })

  it('need the resource of this site, which an older app gets by a link', async () => {
    const older = await registerApp(admin)
    const { client_id } = older.credentials
    await site.payload.betterAuth.$context.then(({ adapter }) => adapter.deleteMany({ model: 'oauthClientResource', where: [{ field: 'clientId', value: client_id }] }))
    await expect(older.connect(member, ['notes:read'])).rejects.toThrow('invalid_target')
    await link(client_id)
    expect((await older.connect(member, ['notes:read'])).access_token).toBeTruthy()
  })

  it('do not even read their own user, which Payload answers with 403', async () => {
    for (const token of [reader, membersToken]) expect((await stranger().fetch('/users/me', { headers: as(token) })).status).toBe(403)
    expect((await member.fetch('/users/me')).json.user.email).toBe(memberUser.email)
  })

  it('leave a signed-in session what it was', async () => {
    expect((await admin.fetch('/users')).json.totalDocs).toBe(await count('users'))
    const { user } = await site.payload.auth({ headers: new Headers({ cookie: admin.cookie, ...as(reader) }) })
    expect(user).not.toHaveProperty('oauthScopes')
  })
})

it('warns at startup when a users collection lets every token of an admin in', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const warnings = () => warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('SECURITY'))
  // What the README showed before 0.15.2.
  const byRole: Access = ({ req }) => (req.user as { role?: string } | null)?.role === 'admin'
  const sites = [
    await startSite('serial', { plugins: oauthPlugins() }),
    await startSite('serial', { plugins: oauthPlugins(), usersAccess: { read: isAdminOrSelf(), create: byRole, update: byRole, delete: byRole } }),
  ]
  await vi.waitFor(() => expect(warnings()).toHaveLength(1))
  expect(warnings()[0]).toContain('"users": create, update, delete\n')
  await Promise.all(sites.map((site) => site.payload.destroy()))
  warn.mockRestore()
}, 60_000)
