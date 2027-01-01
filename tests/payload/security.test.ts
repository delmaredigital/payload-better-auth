/**
 * What must not work: an API key doing more than its permissions say, a member making
 * themselves an admin, an account deleted halfway, two first admins. On a real database,
 * the same on Payload 3 and Payload 4.
 */
import { admin as adminPlugin, bearer, customSession, jwt } from 'better-auth/plugins'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CollectionBeforeDeleteHook, Plugin } from 'payload'
import {
  allowSessionOrPermission, canUpdateOwnFields, createSessionHelpers, getServerSession, getServerUser, isAdmin, isAdminOrSelf, requireApiKey, requirePermission,
} from '../../src/index.js'
import { createPasskeyDevice } from './passkeyDevice.js'
import { onPayload4 } from '../setup/major.js'
import { ORIGIN, PASSWORD, startSite, totpCode, type Browser, type IDType } from './site.js'

type Site = Awaited<ReturnType<typeof startSite>>

const counter = (site: Site) => async (collection: string, where = {}) =>
  (await site.payload.count({ collection, where, overrideAccess: true })).totalDocs

describe.each(['serial', 'uuid'] as IDType[])('with %s ids', (idType) => {
  let site: Site
  let admin: Browser
  let member: Browser
  let adminUser: { id: string; email: string }
  let memberUser: { id: string; email: string }
  let count: ReturnType<typeof counter>

  beforeAll(async () => {
    site = await startSite(idType, { plugins: [adminPlugin(), jwt()], collections: { organizationApiKeyConfigs: [] } })
    count = counter(site)
    ;[admin, member] = [site.browser(), site.browser()]
    adminUser = await admin.signUp('admin')
    memberUser = await member.signUp('member')
  }, 120_000)

  afterAll(async () => {
    await site?.payload.destroy()
  })

  describe("an administrator's API key", () => {
    let key: string
    const stranger = () => site.browser()

    beforeAll(async () => {
      key = (await admin.fetch('/auth/api-key/create', { body: { name: 'key', permissions: { notes: ['read'] } } })).json.key
    })

    describe.each(['x-api-key', 'x-partner-key'])('in %s', (header) => {
      const headers = () => ({ [header]: key })

      it('opens what it was made for', async () => {
        expect((await stranger().fetch('/notes', { headers: headers() })).status).toBe(200)
        const { user } = await site.payload.auth({ headers: new Headers(headers()) })
        expect(user).toMatchObject({ email: adminUser.email, apiKeyScopes: ['notes:read'] })
      })

      it('opens nothing more with a permission for API keys or passkeys', async () => {
        const slugs = ['apikeys', 'passkeys', 'sessions', 'accounts']
        const permissions = Object.fromEntries(slugs.map((slug) => [slug, ['read', 'write']]))
        const { json } = await admin.fetch('/auth/api-key/create', { body: { name: 'wide', permissions } })
        const wide = { [header]: json.key }
        for (const slug of slugs) {
          const { docs } = await site.payload.find({ collection: slug, overrideAccess: true })
          expect((await stranger().fetch(`/${slug}`, { headers: wide })).status, slug).toBe(403)
          expect((await stranger().fetch(`/${slug}`, { headers: wide, body: { name: 'x' } })).status, slug).toBe(403)
          for (const { id } of docs.slice(0, 1)) {
            expect((await stranger().fetch(`/${slug}/${id}`, { method: 'DELETE', headers: wide })).status, slug).toBe(403)
          }
        }
        for (const [path, body] of [['/api-key/list'], ['/api-key/create', { name: 'more' }], ['/passkey/list-user-passkeys']] as const) {
          expect((await stranger().fetch(`/auth${path}`, { headers: wide, ...(body && { body }) })).status, path).toBe(403)
        }
      })

      it.each(['sessions', 'accounts', 'apikeys', 'members', 'users'])('does not read %s', async (slug) => {
        expect((await stranger().fetch(`/${slug}`, { headers: headers() })).status).toBe(403)
      })

      it('changes nothing', async () => {
        const users = await count('users')
        const body = { email: `made-by-${header}@example.test`, name: 'Made', role: 'admin' }
        expect((await stranger().fetch('/users', { headers: headers(), body })).status).toBe(403)
        for (const id of [adminUser.id, memberUser.id]) {
          expect((await stranger().fetch(`/users/${id}`, { headers: headers(), method: 'PATCH', body: { name: 'Changed' } })).status).toBe(403)
          expect((await stranger().fetch(`/users/${id}`, { headers: headers(), method: 'DELETE' })).status).toBe(403)
        }
        expect((await stranger().fetch('/notes', { headers: headers(), body: { title: 'no' } })).status).toBe(403)
        expect(await count('users')).toBe(users)
        expect(await count('users', { name: { equals: 'Changed' } })).toBe(0)
      })

      it('manages no keys', async () => {
        const { docs: [row] } = await site.payload.find({ collection: 'apikeys', limit: 1, depth: 0, overrideAccess: true })
        const keys = await count('apikeys')
        const asKey = (path: string, body?: unknown) => stranger().fetch(`/auth/api-key/${path}`, { headers: headers(), body })
        expect((await asKey('create', { name: 'wider', permissions: { users: ['read', 'write'] } })).status).toBe(403)
        expect((await asKey('update', { keyId: String(row.id), name: 'renamed' })).status).toBe(403)
        expect((await asKey('delete', { keyId: String(row.id) })).status).toBe(403)
        expect((await asKey('list')).status).toBe(403)
        expect((await asKey(`get?id=${row.id}`)).status).toBe(403)
        expect(await count('apikeys')).toBe(keys)
      })

      it.each([
        ['GET', '/list-sessions'], ['GET', '/token'], ['GET', '/admin/list-users'], ['GET', '/organization/list'],
        ['GET', '/passkey/generate-register-options'], ['POST', '/update-user'], ['POST', '/revoke-sessions'],
        ['POST', '/admin/set-role'], ['POST', '/organization/create'], ['POST', '/two-factor/enable'], ['POST', '/delete-user'],
      ])('cannot use Better Auth: %s %s', async (method, path) => {
        const response = await stranger().fetch(`/auth${path}`, {
          headers: headers(), method, body: method === 'POST' ? { name: 'x', slug: 'x', userId: memberUser.id, role: 'admin', password: PASSWORD } : undefined,
        })
        expect(response.status).toBe(403)
        expect(response.headers.getSetCookie()).toEqual([])
      })

      it('may ask whose it is, and gets no cookie or token for it', async () => {
        const response = await stranger().fetch('/auth/get-session', { headers: headers() })
        expect(response.status).toBe(200)
        expect(response.json.user.email).toBe(adminUser.email)
        expect(response.headers.getSetCookie()).toEqual([])
        expect(response.headers.get('set-auth-jwt')).toBeNull()
      })
    })

    it('is still a key when its row cannot be read', async () => {
      const find = site.payload.find.bind(site.payload)
      const spy = vi.spyOn(site.payload, 'find').mockImplementation((async (args: Parameters<typeof find>[0]) => {
        // The strategy's own lookup. Better Auth finds the key by its hash.
        if (args.collection === 'apikeys' && JSON.stringify(args.where).includes('referenceId')) throw new Error('no such collection')
        return find(args)
      }) as never)
      try {
        const headers = { 'x-api-key': key }
        expect((await site.payload.auth({ headers: new Headers(headers) })).user).toMatchObject({ apiKeyScopes: [] })
        expect((await stranger().fetch('/users', { headers })).status).toBe(403)
        // Better Auth knows the key's permissions, so what it was made for still works.
        expect((await stranger().fetch('/notes', { headers })).status).toBe(200)
        expect((await stranger().fetch('/notes', { headers, body: { title: 'no' } })).status).toBe(403)
      } finally {
        spy.mockRestore()
      }
    })

    it('is no session to server code, unless that asks for it', async () => {
      const headers = new Headers({ 'x-partner-key': key })
      expect(await getServerSession(site.payload, headers)).toBeNull()
      expect(await getServerUser(site.payload, headers)).toBeNull()
      expect(await createSessionHelpers().getServerUser(site.payload, headers)).toBeNull()
      expect(await getServerUser(site.payload, headers, { allowTokens: true })).toMatchObject({ email: adminUser.email })
      expect(await createSessionHelpers({ allowTokens: true }).getServerUser(site.payload, headers)).toMatchObject({ email: adminUser.email })
    })

    it('does not turn a session into a key', async () => {
      const { user } = await site.payload.auth({ headers: new Headers({ cookie: admin.cookie, authorization: 'Bearer something' }) })
      expect(user).toMatchObject({ email: adminUser.email })
      expect(user).not.toHaveProperty('apiKeyScopes')
    })
  })

  it('protects the stored role from profile updates when input is false', async () => {
    const result = await admin.fetch('/auth/update-user', { body: { role: 'user' } })
    expect(result.status).toBe(400)
    const stored = await site.payload.findByID({ collection: 'users', id: adminUser.id, overrideAccess: true })
    expect(stored.role).toBe('admin')
  })

  describe('a member', () => {
    const patch = (browser: Browser, id: string, body: object) => browser.fetch(`/users/${id}`, { method: 'PATCH', body })

    it('changes their own name, and nothing else', async () => {
      expect((await patch(member, memberUser.id, { name: 'New name' })).status).toBe(200)
      for (const change of [{ role: 'admin' }, { email: 'other@example.test' }, { emailVerified: true }, { name: 'x', role: 'admin' }]) {
        expect((await patch(member, memberUser.id, change)).status, JSON.stringify(change)).toBe(403)
      }
      const user = await site.payload.findByID({ collection: 'users', id: memberUser.id, overrideAccess: true })
      expect(user).toMatchObject({ name: 'New name', email: memberUser.email, role: 'user' })
    })

    it('changes nobody else, one by one or in bulk', async () => {
      expect((await patch(member, adminUser.id, { name: 'Hacked' })).status).toBe(403)
      expect((await member.fetch('/users?where[id][exists]=true', { method: 'PATCH', body: { name: 'Hacked' } })).status).toBe(403)
      expect((await member.fetch(`/users/${adminUser.id}`, { method: 'DELETE' })).status).toBe(403)
      expect((await member.fetch('/users', { body: { email: 'new@example.test', role: 'admin' } })).status).toBe(403)
      expect(await count('users', { name: { equals: 'Hacked' } })).toBe(0)
    })

    it('leaves the rest to administrators', async () => {
      expect((await patch(admin, memberUser.id, { role: 'admin' })).status).toBe(200)
      expect((await patch(admin, memberUser.id, { role: 'user' })).json.doc.role).toBe('user')
    })
  })

  describe('deleting a user', () => {
    /** Someone with a second factor, a passkey, an organization and an API key. */
    const resident = async (name: string) => {
      const browser = site.browser()
      const user = await browser.signUp(name)
      const device = createPasskeyDevice(ORIGIN)
      const { json: creation } = await browser.fetch('/auth/passkey/generate-register-options')
      await browser.fetch('/auth/passkey/verify-registration', { body: { response: device.register(creation.challenge), name: 'Laptop' } })
      const { json: org } = await browser.fetch('/auth/organization/create', { body: { name, slug: `${name}-${idType}` } })
      await browser.fetch('/auth/organization/invite-member', { body: { email: `friend-of-${name}@example.test`, role: 'member', organizationId: org.id } })
      const { json: { totpURI } } = await browser.fetch('/auth/two-factor/enable', { body: { password: PASSWORD } })
      await browser.fetch('/auth/two-factor/verify-totp', { body: { code: totpCode(totpURI) } })
      await site.payload.create({ collection: 'apikeys', data: { key: `hash-${name}`, referenceId: String(user.id), configId: 'default' }, overrideAccess: true })
      const records = async () => ({
        users: await count('users', { id: { equals: user.id } }),
        sessions: await count('sessions', { user: { equals: user.id } }),
        accounts: await count('accounts', { user: { equals: user.id } }),
        twoFactors: await count('twoFactors', { user: { equals: user.id } }),
        passkeys: await count('passkeys', { user: { equals: user.id } }),
        members: await count('members', { user: { equals: user.id } }),
        invitations: await count('invitations', { inviter: { equals: user.id } }),
        apikeys: await count('apikeys', { referenceId: { equals: String(user.id) } }),
      })
      const before = await records()
      for (const [collection, number] of Object.entries(before)) expect(number, collection).toBeGreaterThan(0)
      return { browser, user, records, before }
    }
    const nothing = { users: 0, sessions: 0, accounts: 0, twoFactors: 0, passkeys: 0, members: 0, invitations: 0, apikeys: 0 }

    it('takes everything of theirs along, when they do it', async () => {
      const others = await count('sessions')
      const { browser, records, before } = await resident('leaver')
      expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBe(200)
      expect(await records()).toEqual(nothing)
      expect(await count('sessions')).toBe(others)
      expect(before.users).toBe(1)
    })

    it("and when an administrator does, through Better Auth or Payload's API", async () => {
      const first = await resident('removed')
      expect((await admin.fetch('/auth/admin/remove-user', { body: { userId: String(first.user.id) } })).status).toBe(200)
      expect(await first.records()).toEqual(nothing)
      const second = await resident('erased')
      expect((await admin.fetch(`/users/${second.user.id}`, { method: 'DELETE' })).status).toBe(200)
      expect(await second.records()).toEqual(nothing)
    })

    it('does nothing at all when something else needs them', async () => {
      const { browser, user, records, before } = await resident('author')
      const { id } = await site.payload.create({ collection: 'articles', data: { author: idType === 'serial' ? Number(user.id) : user.id }, overrideAccess: true })
      const reason = /"articles" still has records with a required "author_id"/
      for (const response of [
        await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } }),
        await admin.fetch('/auth/admin/remove-user', { body: { userId: String(user.id) } }),
      ]) {
        expect(response.status, JSON.stringify(response.json)).toBe(409)
        expect(response.json.message).toMatch(reason)
        expect(await records()).toEqual(before)
      }
      const one = await admin.fetch(`/users/${user.id}`, { method: 'DELETE' })
      expect(one.status).toBe(409)
      expect(one.json.errors[0].message).toMatch(reason)
      expect(await records()).toEqual(before)

      // With someone who can go, in one request.
      const other = await resident('bystander')
      const both = await admin.fetch(`/users?where[id][in]=${user.id},${other.user.id}`, { method: 'DELETE' })
      expect(both.json.errors).toEqual([expect.objectContaining({ message: expect.stringMatching(reason) })])
      expect(await records()).toEqual(before)
      expect(await other.records()).toEqual(nothing)
      expect((await browser.fetch('/users/me')).json.user.email).toBe(user.email)

      await site.payload.delete({ collection: 'articles', id, overrideAccess: true })
      expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBe(200)
      expect(await records()).toEqual(nothing)
    })
  })
})

describe('sites that differ', () => {
  it.each([undefined, '[redacted]', ''])('accepts cookie and bearer sign-ins when customSession projects token as %j', async projectedToken => {
    const stored = new Map<string, string>()
    const site = await startSite('serial', {
      apiKeyConfigs: {},
      plugins: [bearer(), customSession(async ({ user, session: { token, ...visible } }) => ({
        user, session: projectedToken === undefined ? visible : { ...visible, token: projectedToken },
      }))],
      secondaryStorage: { get: key => stored.get(key) ?? null, set: (key, value) => { stored.set(key, value) }, delete: key => { stored.delete(key) } },
    })
    try {
      const manager = site.browser()
      await manager.signUp('manager')
      const login = await site.browser().fetch('/auth/sign-in/email', { body: { email: 'manager@example.test', password: PASSWORD } })
      const token = login.headers.get('set-auth-token')
      expect(token).toBeTruthy()
      const bearerHeaders = { authorization: 'Bearer ' + token }
      for (const [browser, headers] of [[manager, undefined], [site.browser(), bearerHeaders]] as const) {
        const session = (await browser.fetch('/auth/get-session', { headers })).json.session
        expect(session.id).toBeTruthy()
        expect(session.token).toBe(projectedToken)
        expect((await browser.fetch('/auth/api-key/list', { headers })).status).toBe(200)
        expect((await browser.fetch('/auth/api-key/create', { headers, body: { name: 'reader' } })).status).toBe(200)
      }
    } finally { await site.payload.destroy() }
  })

  it.each([undefined, 'generated'] as const)('keeps key records intact when management lacks a matching sign-in (oneCall=%s)', async oneCall => {
    let projectDifferentID = false
    const site = await startSite('serial', {
      oneCall,
      apiKeyConfigs: { enableSessionForAPIKeys: true, customAPIKeyGetter: ctx => ctx.headers?.get('x-site-key') ?? null },
      plugins: [customSession(async ({ user, session }) => ({ user, session: projectDifferentID ? { ...session, id: 'public-id' } : session }))],
    })
    try {
      const manager = site.browser()
      await manager.signUp('manager')
      const permissions = { notes: ['read'] }
      const made = await manager.fetch('/auth/api-key/create', { body: { name: 'reader', permissions } })
      expect(made.status).toBe(200)
      const keyHeaders = { 'x-site-key': made.json.key }
      const caller = site.browser()
      expect((await caller.fetch('/auth/get-session', { headers: keyHeaders })).json.user.email).toBe('manager@example.test')

      const records = async () => (await site.payload.find({ collection: 'apikeys', overrideAccess: true })).docs
        .map(({ id, name, permissions }) => ({ id, name, permissions }))
      const before = await records()
      const keyId = String(made.json.id)
      projectDifferentID = true
      for (const [browser, headers] of [[caller, keyHeaders], [manager, undefined]] as const) {
        for (const [operation, body] of [
          ['create', { name: 'another reader', permissions }], ['update', { keyId, name: 'changed' }], ['delete', { keyId }],
        ] as const) {
          const res = await browser.fetch('/auth/api-key/' + operation, { headers, body })
          expect([401, 403], operation).toContain(res.status)
          expect(await records()).toEqual(before)
        }
      }
    } finally { await site.payload.destroy() }
  })

  const sites: Site[] = []
  const start = async (...args: Parameters<typeof startSite>) => {
    const site = await startSite(...args)
    sites.push(site)
    return site
  }
  afterAll(() => Promise.all(sites.map((site) => site.payload.destroy())))

  describe('Local API with an administrator document read from users', () => {
    let site: Site
    let adminDoc: { id: number | string; role: string }

    beforeAll(async () => {
      site = await start('serial', {
        additionalFields: { credits: { type: 'number', input: false } },
        latePlugins: [config => {
          const users = config.collections!.find(collection => collection.slug === 'users')!
          const role = users.fields.find(field => field.type === 'select' && field.name === 'role')
          if (role?.type === 'select') role.options.push('editor')
          // The Local API fills in collection before hooks run. A site can supply its own stored user here.
          for (const collection of config.collections!.filter(c => ['users', 'sessions'].includes(c.slug))) {
            collection.hooks ??= {}
            collection.hooks.beforeOperation ??= []
            collection.hooks.beforeOperation.push(({ req }) => {
              if (adminDoc && req.payloadAPI === 'local' && req.user?.collection === 'users' && req.user.id === adminDoc.id) req.user = adminDoc
            })
          }
          return config
        }],
      })
      const { id } = await site.browser().signUp('admin')
      const doc = await site.payload.db.findOne({ collection: 'users', where: { id: { equals: id } }, select: { role: true } })
      expect(doc).toMatchObject({ role: 'admin' })
      expect(doc).not.toHaveProperty('collection')
      adminDoc = doc!
    })

    it('preserves the role assigned by the administrator on create', async () => {
      const created = await site.payload.create({
        collection: 'users', data: { email: 'editor@example.test', name: 'Editor', emailVerified: true, role: 'editor' },
        user: adminDoc, overrideAccess: false,
      })
      expect(created.role).toBe('editor')
    })

    it('lets the administrator read generated sessions', async () => {
      const sessions = await site.payload.find({ collection: 'sessions', user: adminDoc, overrideAccess: false })
      expect(sessions.totalDocs).toBe(1)
    })

    it('lets the administrator update a protected additional field on their own record', async () => {
      const updated = await site.payload.update({
        collection: 'users', id: adminDoc.id, data: { credits: 5 }, user: adminDoc, overrideAccess: false,
      })
      expect(updated.credits).toBe(5)
    })
  })

  it('scopes role and self access to users while preserving public organization reads', async () => {
    const scope = { userSlug: 'users' }
    const site = await start('serial', {
      usersAccess: { read: isAdminOrSelf(scope), update: canUpdateOwnFields(scope), create: isAdmin(scope), delete: isAdmin(scope) },
      collections: {
        customizeCollection: (model, collection) => {
          if (model === 'organization') return { ...collection, versions: true, access: { read: () => true } }
          if (model === 'session') return { ...collection, versions: true }
          return collection
        },
      },
      latePlugins: [config => ({ ...config, collections: [...config.collections!, {
        slug: 'customers', auth: true,
        access: { read: ({ req }) => req.user?.collection === 'customers' && { id: { equals: req.user.id } } },
        fields: [{ name: 'role', type: 'text' }],
      }] })],
    })
    const staff = site.browser()
    const first = await staff.signUp('first')
    const visitor = site.browser()
    expect((await visitor.fetch('/organizations')).status).toBe(200)
    expect((await visitor.fetch('/organizations/versions')).status).toBe(onPayload4 ? 200 : 403)
    expect((await visitor.fetch('/sessions')).status).toBe(403)
    const email = 'customer@example.test'
    const customer = await site.payload.create({ collection: 'customers', overrideAccess: true, data: { email, password: PASSWORD, role: 'admin' } })
    expect(String(customer.id)).toBe(String(first.id))
    const signedIn = site.browser()
    expect((await signedIn.fetch('/customers/login', { body: { email, password: PASSWORD } })).status).toBe(200)
    expect((await signedIn.fetch('/customers/me?depth=0')).json.user.collection).toBe('customers')
    for (const path of ['/users', `/users/${first.id}`, '/sessions', '/sessions/versions', '/organizations', '/organizations/versions']) {
      expect((await signedIn.fetch(path)).status, path).toBe(403)
      expect((await staff.fetch(path)).status, path).toBe(200)
    }
    expect((await signedIn.fetch(`/users/${first.id}`, { method: 'PATCH', body: { name: 'first' } })).status).toBe(403)

    const member = site.browser()
    await member.signUp('member')
    const body = { name: 'Club', slug: 'club' }
    expect((await signedIn.fetch('/organizations', { body })).status).toBe(403)
    expect((await member.fetch('/organizations', { body })).status).toBe(403)
    const org = await staff.fetch('/auth/organization/create', { body })
    expect(org.status).toBe(200)
    const path = `/organizations/${org.json.id}`
    const update = { method: 'PATCH', body: { name: 'New club' } }
    expect((await signedIn.fetch(path, update)).status).toBe(403)
    expect((await member.fetch(path, update)).status).toBe(403)
    expect((await member.fetch('/organizations/versions')).status).toBe(onPayload4 ? 200 : 403)
    expect((await signedIn.fetch(path, { method: 'DELETE' })).status).toBe(403)
    expect((await member.fetch(path, { method: 'DELETE' })).status).toBe(403)
  })

  it('warns at startup and keeps serving profiles when the role accepts input', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const site = await start('serial', { additionalFields: { role: { type: 'string', defaultValue: 'user' } } })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('user.additionalFields.role'))
      await site.browser().signUp('first')
      const member = site.browser()
      const { id } = await member.signUp('member')
      const profile = { name: 'Updated name', role: 'user' }
      expect((await member.fetch('/auth/update-user', { body: profile })).status).toBe(200)
      expect(await site.payload.findByID({ collection: 'users', id, overrideAccess: true })).toMatchObject(profile)
    } finally {
      warn.mockRestore()
    }
  })

  it('makes one administrator when many people sign up first at the same moment', async () => {
    for (let round = 0; round < 3; round++) {
      const site = await start('serial')
      const count = counter(site)
      await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => site.browser().signUp(name)))
      expect(await count('users')).toBe(6)
      expect(await count('users', { role: { equals: 'admin' } })).toBe(1)
    }
  }, 120_000)

  it("deletes nothing when a hook of the site's own refuses", async () => {
    const site = await start('serial', { usersHooks: { beforeDelete: [() => { throw new Error('Not this one') }] } })
    const count = counter(site)
    const browser = site.browser()
    await browser.signUp('kept')
    expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBeGreaterThanOrEqual(400)
    expect([await count('users'), await count('sessions'), await count('accounts')]).toEqual([1, 1, 1])
  }, 60_000)

  describe('deletes a user whole or not at all, when it goes wrong late', () => {
    const ways: Record<string, (admin: Browser, browser: Browser, id: string) => Promise<unknown>> = {
      'their own request': (_, browser) => browser.fetch('/auth/delete-user', { body: { password: PASSWORD } }),
      'Better Auth for an administrator': (admin, _, id) => admin.fetch('/auth/admin/remove-user', { body: { userId: String(id) } }),
      "Payload's API": (admin, _, id) => admin.fetch(`/users/${id}`, { method: 'DELETE' }),
      "Payload's API in bulk": (admin, _, id) => admin.fetch(`/users?where[id][in]=${id}`, { method: 'DELETE' }),
    }
    const lateHook = (hook: CollectionBeforeDeleteHook): Plugin => (config) => ({
      ...config,
      collections: config.collections!.map((collection) => collection.slug === 'users'
        ? { ...collection, hooks: { ...collection.hooks, beforeDelete: [...collection.hooks!.beforeDelete!, hook] } }
        : collection),
    })
    const failures: Record<string, Parameters<typeof startSite>[1]> = {
      'a hook after ours refuses': { latePlugins: [lateHook(() => { throw new Error('Too late') })] },
      'something starts to need them': {
        latePlugins: [lateHook(async ({ id, req }) => { await req.payload.create({ collection: 'articles', data: { author: id }, overrideAccess: true, req }) })],
      },
      'a hook on their records refuses': {
        collections: {
          customizeCollection: (model, collection) => model === 'apikey'
            ? { ...collection, hooks: { beforeDelete: [() => { throw new Error('Not this one') }] } }
            : collection,
        },
      },
    }

    const other = process.env.POSTGRES_URL ? { transactions: false } : { transactions: true }
    const cases = Object.keys(failures).flatMap((failure) => [[failure, {}], [failure, other]] as const)

    it.each(cases)('%s (%j)', async (failure, database) => {
      const site = await start('serial', { plugins: [adminPlugin()], ...database, ...failures[failure], collections: { organizationApiKeyConfigs: [], ...failures[failure]!.collections } })
      const count = counter(site)
      const admin = site.browser()
      await admin.signUp('admin')
      for (const [way, remove] of Object.entries(ways)) {
        const browser = site.browser()
        const { id } = await browser.signUp(`user-${Object.keys(ways).indexOf(way)}`)
        await browser.fetch('/auth/two-factor/enable', { body: { password: PASSWORD } })
        await site.payload.create({ collection: 'apikeys', data: { key: way, referenceId: String(id), configId: 'default' }, overrideAccess: true })
        const records = async () => [
          await count('users', { id: { equals: id } }), await count('sessions', { user: { equals: id } }), await count('accounts', { user: { equals: id } }),
          await count('twoFactors', { user: { equals: id } }), await count('apikeys', { referenceId: { equals: String(id) } }),
        ]
        expect(await records(), way).toEqual([1, 1, 1, 1, 1])
        await remove(admin, browser, id)
        expect(await records(), way).toEqual([1, 1, 1, 1, 1])
        expect((await browser.fetch('/users/me')).json.user?.id, way).toBeDefined()
      }
    }, 120_000)

    it('deletes everyone else in the same request', async () => {
      const site = await start('serial', {
        collections: { organizationApiKeyConfigs: [] },
        latePlugins: [lateHook(({ id }) => { if (Number(id) % 2 === 0) throw new Error('Even') })],
      })
      const admin = site.browser()
      await admin.signUp('admin')
      const people = []
      for (const name of ['b', 'c', 'd', 'e']) people.push(await site.browser().signUp(name))
      await admin.fetch(`/users?where[id][in]=${people.map(({ id }) => id).join(',')}`, { method: 'DELETE' })
      const left = async (collection: string, field: string) =>
        (await site.payload.find({ collection, depth: 0, sort: field, overrideAccess: true })).docs.map((doc) => Number((doc as Record<string, unknown>)[field]))
      expect(await left('users', 'id')).toEqual([1, 2, 4])
      expect(await left('sessions', 'user')).toEqual([1, 2, 4])
      expect(await left('accounts', 'user')).toEqual([1, 2, 4])
    }, 60_000)
  })

  it('ends the invitations of someone who leaves, in every organization, and no others', async () => {
    const site = await start('serial', { collections: { organizationApiKeyConfigs: [] } })
    const [owner, guest, friend] = [site.browser(), site.browser(), site.browser()]
    const ownerUser = await owner.signUp('owner')
    const guestUser = await guest.signUp('guest')
    const friendUser = await friend.signUp('friend')
    const { json: org } = await owner.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
    await site.payload.create({
      collection: 'members', data: { organization: Number(org.id), user: Number(guestUser.id), role: 'admin', createdAt: new Date().toISOString() }, overrideAccess: true,
    })
    const invite = async (browser: Browser, email: string) => {
      const { status, json } = await browser.fetch('/auth/organization/invite-member', { body: { email, role: 'member', organizationId: org.id } })
      expect(status).toBe(200)
      return json
    }
    const ended = await invite(guest, friendUser.email)
    const kept = await invite(owner, 'other@example.test')
    expect((await guest.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBe(200)

    const { docs } = await site.payload.find({ collection: 'invitations', depth: 0, overrideAccess: true })
    expect(docs).toEqual([expect.objectContaining({ id: Number(kept.id), inviter: Number(ownerUser.id) })])
    await site.payload.update({ collection: 'users', id: friendUser.id, data: { emailVerified: true }, overrideAccess: true })
    const accept = (invitationId: string) => friend.fetch('/auth/organization/accept-invitation', { body: { invitationId } })
    expect((await accept(String(ended.id))).status).toBe(400)
    expect((await accept(String((await invite(owner, friendUser.email)).id))).status).toBe(200)
  }, 60_000)

  describe.each([true, false])('an API key (makes sessions: %s)', (enableSessionForAPIKeys) => {
    let site: Site
    let admin: Browser
    let second: { id: string; email: string }
    let member: { id: string; email: string }
    const keys: Record<string, string> = {}
    const status = async (key: string, path = '/notes') => (await site.browser().fetch(path, { headers: { 'x-api-key': keys[key] } })).status
    const set = (id: string, data: object) => site.payload.update({ collection: 'users', id, data, overrideAccess: true })

    beforeAll(async () => {
      const rateLimit = { enabled: false }
      site = await start('serial', {
        plugins: [adminPlugin()],
        apiKeyConfigs: [{ configId: 'default', enableSessionForAPIKeys, rateLimit }, { configId: 'teams', references: 'organization', rateLimit }],
        collections: { organizationApiKeyConfigs: ['teams'] },
        latePlugins: [(config) => ({
          ...config,
          collections: [...config.collections!, ...Object.entries({
            forkeys: requirePermission('notes', 'read'), foranyone: requirePermission('notes', 'read', { allowAnyOwner: true }), anykey: requireApiKey(),
          }).map(([slug, read]) => ({ slug, access: { read }, fields: [] }))],
        })],
      })
      admin = site.browser()
      await admin.signUp('admin')
      second = await site.browser().signUp('second')
      member = await site.browser().signUp('member')
      await set(second.id, { role: 'admin' })
      const { json: org } = await admin.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
      const make = async (name: string, body: object) => {
        const api = site.payload.betterAuth.api as unknown as { createApiKey: (args: object) => Promise<{ key: string }> }
        keys[name] = (await api.createApiKey({ body: { name, permissions: { notes: ['read'] }, ...body } })).key
      }
      await make('second', { userId: String(second.id) })
      await make('member', { userId: String(member.id) })
      // The organization has the id of the admin.
      await make('organization', { configId: 'teams', organizationId: String(org.id), userId: '1' })
    }, 60_000)

    it('counts for a rule about keys while its owner may manage keys', async () => {
      expect(await status('second', '/forkeys')).toBe(200)
      await set(second.id, { role: 'user' })
      expect(await status('second', '/forkeys')).toBe(403)
      // As a member they may still read notes, through a key too.
      expect([await status('second'), await status('second', '/foranyone'), await status('second', '/anykey')]).toEqual([200, 200, 200])
      await set(second.id, { role: 'admin' })
      expect(await status('second', '/forkeys')).toBe(200)
      expect([await status('member', '/forkeys'), await status('member', '/foranyone')]).toEqual([403, 200])
    })

    it('says once why a key with the permission was refused, and not for other reasons', async () => {
      vi.resetModules()
      const { requirePermission: fresh } = await import('../../src/index.js')
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const ask = async (key: string, action: string) => {
        const headers = new Headers({ 'x-api-key': keys[key] })
        const { user } = await site.payload.auth({ headers })
        return fresh('notes', action)({ req: { payload: site.payload, headers, user } } as never)
      }
      expect([await ask('second', 'read'), await ask('member', 'write')]).toEqual([true, false])
      expect(warn).not.toHaveBeenCalled()
      expect([await ask('member', 'read'), await ask('member', 'read')]).toEqual([false, false])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toContain('allowAnyOwner: true')
      warn.mockRestore()
    })

    it('stops with a ban of its owner, and works again when that ends', async () => {
      const all = async () => [await status('second'), await status('second', '/forkeys'), await status('second', '/foranyone'), await status('second', '/anykey')]
      for (const [ban, answer] of [
        [{ banned: true, banExpires: null }, 403],
        [{ banned: true, banExpires: new Date(Date.now() + 1e8).toISOString() }, 403],
        [{ banned: true, banExpires: new Date(Date.now() - 1e4).toISOString() }, 200],
        [{ banned: false, banExpires: null }, 200],
      ] as const) {
        await set(second.id, ban)
        expect(await all(), JSON.stringify(ban)).toEqual([answer, answer, answer, answer])
        const headers = new Headers({ 'x-api-key': keys.second })
        const owner = enableSessionForAPIKeys && answer === 200 ? expect.objectContaining({ email: second.email }) : null
        expect(await getServerUser(site.payload, headers, { allowTokens: true })).toEqual(owner)
        expect((await site.browser().fetch('/auth/get-session', { headers: { 'x-api-key': keys.second } })).json?.user ?? null).toEqual(owner)
      }
    })

    it('of an organization works as before, whoever has the same id', async () => {
      // With sessions for keys, Better Auth refuses those of organizations before any rule is asked.
      expect(await status('organization', '/forkeys')).toBe(200)
      await set('1', { role: 'user', banned: true })
      expect(await status('organization', '/forkeys')).toBe(200)
      await set('1', { role: 'admin', banned: false })
    })

    it('stops when its owner is gone', async () => {
      const row = { key: 'x', name: 'left behind', referenceId: '999', configId: 'default' }
      await site.payload.update({ collection: 'apikeys', where: { name: { equals: 'member' } }, data: { referenceId: row.referenceId }, overrideAccess: true })
      expect([await status('member'), await status('member', '/foranyone'), await status('member', '/anykey')]).toEqual([403, 403, 403])
    })
  })

  it('keeps the api-key configuration that was asked for', async () => {
    const site = await start('serial', {
      apiKeyConfigs: [{ configId: 'default', enableSessionForAPIKeys: true }, { configId: 'partners', defaultPrefix: 'partner_' }, { configId: 'teams', references: 'organization', enableMetadata: true }],
      collections: { organizationApiKeyConfigs: ['teams'] },
    })
    const admin = site.browser()
    const user = await admin.signUp('admin')
    await site.browser().signUp('second')
    const { json: org } = await admin.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
    const create = async (body: object) => (await admin.fetch('/auth/api-key/create', { body: { name: 'key', ...body } })).json
    expect(await create({})).toMatchObject({ configId: 'default', referenceId: String(user.id) })
    const partner = await create({ configId: 'partners' })
    expect(partner).toMatchObject({ configId: 'partners', referenceId: String(user.id) })
    expect(partner.key).toMatch(/^partner_/)
    expect(await create({ configId: 'teams', organizationId: org.id })).toMatchObject({ configId: 'teams', referenceId: String(org.id) })
  }, 60_000)

  it('lets administrators keep editing where a site has its own rules, and a site let keys in', async () => {
    const site = await start('serial', {
      collections: {
        access: { read: ({ req }) => Boolean(req.user) },
        customizeCollection: (model, collection) => model === 'member'
          ? { ...collection, access: { ...collection.access, read: allowSessionOrPermission('members', 'read') } }
          : collection,
      },
    })
    const [admin, member] = [site.browser(), site.browser()]
    await admin.signUp('admin')
    await member.signUp('member')
    const { json: org } = await admin.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
    const rename = (browser: Browser, headers = {}) =>
      browser.fetch(`/organizations/${org.id}`, { method: 'PATCH', headers, body: { name: 'Renamed' } })
    expect((await rename(member)).status).toBe(403)
    const { json: { key } } = await admin.fetch('/auth/api-key/create', { body: { name: 'key', permissions: { members: ['read'], organizations: ['write'] } } })
    expect((await rename(site.browser(), { 'x-api-key': key })).status).toBe(403)
    expect((await rename(admin)).status).toBe(200)
    expect((await site.browser().fetch('/members', { headers: { 'x-api-key': key } })).status).toBe(200)
    expect((await site.browser().fetch('/organizations', { headers: { 'x-api-key': key } })).status).toBe(403)
  }, 60_000)

  describe.each(['serial', 'uuid'] as IDType[])('deleting someone who has API keys, with %s ids', (idType) => {
    const both = [{ configId: 'default' }, { configId: 'teams', references: 'organization' as const }]
    /** The first user and the first organization: with numbers for ids, both are 1. */
    const run = async ({ keys, ...options }: { keys: string[] } & Parameters<typeof start>[1]) => {
      const site = await start(idType, options)
      const browser = site.browser()
      const user = await browser.signUp('owner')
      const { json: org } = await browser.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
      expect(String(org.id) === String(user.id)).toBe(idType === 'serial')
      const api = site.payload.betterAuth.api as unknown as { createApiKey: (args: object) => Promise<unknown> }
      for (const configId of keys) {
        const owner = { userId: String(user.id), ...(configId === 'teams' && { organizationId: String(org.id) }) }
        await api.createApiKey({ body: { name: configId, configId, ...owner } })
      }
      const { status, json } = await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })
      const { docs } = await site.payload.find({ collection: 'apikeys', overrideAccess: true })
      return { status, message: json?.message, users: await counter(site)('users'), sessions: await counter(site)('sessions'), keys: docs.map(({ configId }) => configId).sort() }
    }
    const deleted = { status: 200, users: 0, sessions: 0 }

    it('deletes them when no keys belong to organizations', async () => {
      expect(await run({ keys: ['default'] })).toMatchObject({ ...deleted, keys: [] })
    }, 60_000)

    it('deletes them when organizations can have keys, but theirs has none', async () => {
      expect(await run({ keys: ['default'], apiKeyConfigs: both })).toMatchObject({ ...deleted, keys: [] })
    }, 60_000)

    it('asks first when an organization with the same id has keys, and says what to do', async () => {
      const answer = await run({ keys: ['default', 'teams'], apiKeyConfigs: both })
      if (idType === 'uuid') return expect(answer).toMatchObject({ ...deleted, keys: ['teams'] })
      expect(answer).toMatchObject({ status: 409, users: 1, sessions: 1, keys: ['default', 'teams'] })
      expect(answer.message).toContain("organizationApiKeyConfigs: ['teams']")
    }, 60_000)

    it('leaves the keys it was told about', async () => {
      const collections = { organizationApiKeyConfigs: ['teams'] }
      expect(await run({ keys: ['default', 'teams'], apiKeyConfigs: both, collections })).toMatchObject({ ...deleted, keys: ['teams'] })
    }, 60_000)
  })

  it.each([
    ['the field the plugin adds', {}],
    ["the site's own field", { usersFields: [{ type: 'row' as const, fields: [{ name: 'twoFactorEnabled', type: 'checkbox' as const, required: true, defaultValue: false }] }] }],
  ])('lets nobody turn the second factor on or off by saving a user (%s)', async (_, options) => {
    const site = await start('serial', options)
    const [admin, member] = [site.browser(), site.browser()]
    const users = [await admin.signUp('admin'), await member.signUp('member')]
    const stored = async (id: string) => (await site.payload.findByID({ collection: 'users', id, overrideAccess: true })) as unknown as { name: string; twoFactorEnabled: boolean }
    const { json: { totpURI } } = await admin.fetch('/auth/two-factor/enable', { body: { password: PASSWORD } })
    expect((await admin.fetch('/auth/two-factor/verify-totp', { body: { code: totpCode(totpURI) } })).status).toBe(200)
    expect((await stored(users[0].id)).twoFactorEnabled).toBe(true)

    // A form that was opened before still says `false`. The rest of it is saved.
    const save = (id: string, body: object) => admin.fetch(`/users/${id}`, { method: 'PATCH', body })
    expect((await save(users[0].id, { name: 'Renamed', twoFactorEnabled: false })).status).toBe(200)
    expect(await stored(users[0].id)).toMatchObject({ name: 'Renamed', twoFactorEnabled: true })
    expect((await save(users[1].id, { twoFactorEnabled: true })).status).toBe(200)
    expect((await stored(users[1].id)).twoFactorEnabled).toBeFalsy()
    const next = await site.browser().fetch('/auth/sign-in/email', { body: { email: users[0].email, password: PASSWORD } })
    expect(next.json.twoFactorRedirect).toBe(true)

    // Better Auth still can, and so can the site's own code
    expect((await admin.fetch('/auth/two-factor/disable', { body: { password: PASSWORD } })).status).toBe(200)
    expect((await stored(users[0].id)).twoFactorEnabled).toBe(false)
    await site.payload.update({ collection: 'users', id: users[1].id, data: { twoFactorEnabled: true } as never, overrideAccess: true })
    expect((await stored(users[1].id)).twoFactorEnabled).toBe(true)
  }, 60_000)

  it('keeps the generated collections closed where custom rules leave gaps, and to keys always', async () => {
    const site = await start('serial', {
      plugins: [adminPlugin()],
      additionalFields: { credits: { type: 'number', input: false, defaultValue: 1 }, since: { type: 'date', input: false, defaultValue: () => new Date() } },
      usersAccess: { read: isAdminOrSelf(), create: isAdmin(), update: isAdminOrSelf(), delete: isAdmin() },
      collections: { access: { read: ({ req }) => Boolean(req.user) } },
    })
    const [admin, member] = [site.browser(), site.browser()]
    await admin.signUp('admin')
    const user = await member.signUp('member')
    expect((await member.fetch('/accounts')).status).toBe(200)
    expect((await member.fetch('/accounts?where[id][exists]=true', { method: 'DELETE' })).status).toBe(403)
    expect((await member.fetch('/sessions', { body: { user: user.id, token: 'x', expiresAt: '2100-01-01' } })).status).toBe(403)
    const { json: { key } } = await admin.fetch('/auth/api-key/create', { body: { name: 'key', permissions: { accounts: ['read'] } } })
    expect((await site.browser().fetch('/accounts', { headers: { 'x-api-key': key } })).status).toBe(403)

    // Better Auth says people don't set these themselves, so neither does this collection.
    await site.payload.update({ collection: 'users', id: user.id, data: { twoFactorEnabled: true, banned: true, banExpires: '2020-01-01T00:00:00.000Z' }, overrideAccess: true })
    const patch = (body: object) => member.fetch(`/users/${user.id}`, { method: 'PATCH', body })
    // A tab from before they turned it on sends the old value along. The rest of that save counts.
    expect((await patch({ twoFactorEnabled: false, name: 'From an old tab' })).status).toBe(200)
    expect(await site.payload.findByID({ collection: 'users', id: user.id, overrideAccess: true })).toMatchObject({ twoFactorEnabled: true, name: 'From an old tab' })
    for (const change of [{ banned: false, name: 'Mine' }, { credits: 5 }]) {
      const { status, json } = await patch(change)
      expect(status).toBe(403)
      expect(json.errors[0].message).toContain(`You can't change "${Object.keys(change)[0]}"`)
    }
    // The admin panel sends the whole form.
    const { json: form } = await member.fetch(`/users/${user.id}`)
    expect((await patch({ ...form, name: 'Mine' })).status).toBe(200)
    expect(await site.payload.findByID({ collection: 'users', id: user.id, overrideAccess: true }))
      .toMatchObject({ twoFactorEnabled: true, banned: true, name: 'Mine' })
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { banned: false } })
    expect(await site.payload.findByID({ collection: 'users', id: user.id, overrideAccess: true })).toMatchObject({ banned: false })
  }, 60_000)
})
