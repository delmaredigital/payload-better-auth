/**
 * What must not work: an API key doing more than its permissions say, a member making
 * themselves an admin, an account deleted halfway, two first admins. On a real database,
 * the same on Payload 3 and Payload 4.
 */
import { admin as adminPlugin, jwt } from 'better-auth/plugins'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createSessionHelpers, getServerSession, getServerUser, isAdmin, isAdminOrSelf } from '../../src/index.js'
import { createPasskeyDevice } from './passkeyDevice.js'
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
      expect(await getServerUser(site.payload, headers, { allowApiKeys: true })).toMatchObject({ email: adminUser.email })
      expect(await createSessionHelpers({ allowApiKeys: true }).getServerUser(site.payload, headers)).toMatchObject({ email: adminUser.email })
    })

    it('does not turn a session into a key', async () => {
      const { user } = await site.payload.auth({ headers: new Headers({ cookie: admin.cookie, authorization: 'Bearer something' }) })
      expect(user).toMatchObject({ email: adminUser.email })
      expect(user).not.toHaveProperty('apiKeyScopes')
    })
  })

  describe('a member', () => {
    const patch = (browser: Browser, id: string, body: object) => browser.fetch(`/users/${id}`, { method: 'PATCH', body })

    it('changes their own name, and nothing else', async () => {
      expect((await patch(member, memberUser.id, { name: 'New name' })).status).toBe(200)
      for (const change of [{ role: 'admin' }, { email: 'other@example.test' }, { emailVerified: true }, { twoFactorEnabled: false }, { name: 'x', role: 'admin' }]) {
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
      expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBeGreaterThanOrEqual(400)
      expect(await records()).toEqual(before)
      expect((await admin.fetch(`/users/${user.id}`, { method: 'DELETE' })).status).toBeGreaterThanOrEqual(400)
      expect(await records()).toEqual(before)
      expect((await browser.fetch('/users/me')).json.user.email).toBe(user.email)

      await site.payload.delete({ collection: 'articles', id, overrideAccess: true })
      expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBe(200)
      expect(await records()).toEqual(nothing)
    })
  })
})

describe('sites that differ', () => {
  const sites: Site[] = []
  const start = async (...args: Parameters<typeof startSite>) => {
    const site = await startSite(...args)
    sites.push(site)
    return site
  }
  afterAll(() => Promise.all(sites.map((site) => site.payload.destroy())))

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

  it("asks before it deletes keys that may be an organization's, and leaves those it was told about", async () => {
    const run = async (collections?: { organizationApiKeyConfigs: string[] }) => {
      const site = await start('serial', { collections })
      const browser = site.browser()
      const user = await browser.signUp('owner')
      const { json: org } = await browser.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
      expect(String(org.id)).toBe(String(user.id))
      for (const configId of ['default', 'teams']) {
        await site.payload.create({ collection: 'apikeys', data: { key: configId, referenceId: String(user.id), configId }, overrideAccess: true })
      }
      const { status } = await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })
      const { docs } = await site.payload.find({ collection: 'apikeys', overrideAccess: true })
      return { deleted: status === 200, users: await counter(site)('users'), sessions: await counter(site)('sessions'), keys: docs.map(({ configId }) => configId).sort() }
    }
    expect(await run()).toEqual({ deleted: false, users: 1, sessions: 1, keys: ['default', 'teams'] })
    expect(await run({ organizationApiKeyConfigs: ['teams'] })).toEqual({ deleted: true, users: 0, sessions: 0, keys: ['teams'] })
  }, 120_000)

  it('keeps the generated collections closed where custom rules leave gaps, and to keys always', async () => {
    const site = await start('serial', {
      plugins: [adminPlugin()],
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
    await site.payload.update({ collection: 'users', id: user.id, data: { twoFactorEnabled: true, banned: true }, overrideAccess: true })
    await member.fetch(`/users/${user.id}`, { method: 'PATCH', body: { twoFactorEnabled: false, banned: false, name: 'Mine' } })
    expect(await site.payload.findByID({ collection: 'users', id: user.id, overrideAccess: true }))
      .toMatchObject({ twoFactorEnabled: true, banned: true, name: 'Mine' })
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { banned: false } })
    expect(await site.payload.findByID({ collection: 'users', id: user.id, overrideAccess: true })).toMatchObject({ banned: false })
  }, 60_000)
})
