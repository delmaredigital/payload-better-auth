/**
 * What a site does with this plugin, from sign-up to passkeys, on a real
 * database. The same expectations hold on Payload 3 and Payload 4.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getServerSession } from '../../src/index.js'
import { onPayload4 } from '../setup/major.js'
import { createPasskeyDevice } from './passkeyDevice.js'
import { ORIGIN, PASSWORD, startSite, totpCode, type Browser, type IDType } from './site.js'

describe.each(['serial', 'uuid'] as IDType[])('a site with %s ids', (idType) => {
  let site: Awaited<ReturnType<typeof startSite>>
  let admin: Browser
  let member: Browser
  let anonymous: Browser
  let adminUser: { id: string; email: string }
  let memberUser: { id: string; email: string }

  beforeAll(async () => {
    site = await startSite(idType)
    ;[admin, member, anonymous] = [site.browser(), site.browser(), site.browser()]
    adminUser = await admin.signUp('admin')
    memberUser = await member.signUp('member')
  }, 120_000)

  afterAll(async () => {
    await site?.payload.destroy()
  })

  const count = async (collection: string, where = {}) =>
    (await site.payload.count({ collection, where, overrideAccess: true })).totalDocs

  /** The user as access rules see it. */
  const userOf = async (headers: Record<string, string>) =>
    (await site.payload.auth({ headers: new Headers(headers) })).user as Record<string, unknown> | null

  it('runs on the Payload under test', async () => {
    const { version } = (await import(onPayload4
      ? '../../compat/payload-4/node_modules/payload/package.json'
      : '../../node_modules/payload/package.json')).default as { version: string }
    expect(version.startsWith(onPayload4 ? '4.' : '3.')).toBe(true)
    expect('createLocalReq' in (await import('payload'))).toBe(!onPayload4)
  })

  describe('sessions', () => {
    it('makes the first user an admin, and nobody after that', async () => {
      expect((await admin.fetch('/users/me')).json.user).toMatchObject({ email: adminUser.email, role: 'admin' })
      expect((await member.fetch('/users/me')).json.user).toMatchObject({ email: memberUser.email, role: 'user' })
      const eve = site.browser()
      const attempt = await eve.fetch('/auth/sign-up/email', {
        body: { email: 'eve@example.test', name: 'Eve', password: PASSWORD, role: 'admin' },
      })
      expect(attempt.status).toBe(200)
      expect((await eve.fetch('/users/me')).json.user.role).toBe('user')
      expect(await count('users', { role: { equals: 'admin' } })).toBe(1)
    })

    it('signs out and in again', async () => {
      const browser = site.browser()
      const user = await browser.signUp('returning')
      expect((await browser.fetch('/auth/sign-out', { body: {} })).status).toBe(200)
      expect((await browser.fetch('/users/me')).json.user).toBeNull()
      expect((await browser.fetch('/auth/sign-in/email', { body: { email: user.email, password: 'wrong password' } })).status).toBe(401)
      expect((await browser.fetch('/auth/sign-in/email', { body: { email: user.email, password: PASSWORD } })).status).toBe(200)
      expect((await browser.fetch('/users/me')).json.user).toMatchObject({ email: user.email })
    })

    it('reads the session on the server, through the helper and through payload.auth', async () => {
      const headers = new Headers({ cookie: member.cookie })
      expect(String((await getServerSession(site.payload, headers))?.user.id)).toBe(memberUser.id)
      const { user } = await site.payload.auth({ headers })
      expect(user).toMatchObject({ email: memberUser.email, collection: 'users', _strategy: 'better-auth' })
      expect(await getServerSession(site.payload, new Headers())).toBeNull()
      expect((await site.payload.auth({ headers: new Headers() })).user).toBeNull()
    })

    async function withSession(name: string, state: 'deleted' | 'expired' | 'due for renewal') {
      const browser = site.browser()
      const { email, id } = await browser.signUp(name)
      expect(browser.cookie).toContain('better-auth.session_token=')
      const where = { user: { equals: id } }
      if (state === 'deleted') {
        await site.payload.delete({ collection: 'sessions', where, overrideAccess: true })
      } else {
        const expiresAt = new Date(Date.now() + (state === 'expired' ? -60_000 : 60_000)).toISOString()
        await site.payload.update({ collection: 'sessions', where, data: { expiresAt }, overrideAccess: true })
      }
      return { browser, email }
    }

    const signIn = (browser: Browser, email: string, password = PASSWORD) =>
      browser.fetch('/auth/sign-in/email', { body: { email, password } })

    it.each(['deleted', 'expired'] as const)('signs in on the first try after the session was %s', async (state) => {
      const { browser, email } = await withSession(state, state)
      expect((await signIn(browser, email)).status).toBe(200)
      expect((await browser.fetch('/users/me')).json.user).toMatchObject({ email })
    })

    it('clears an ended session after a wrong password', async () => {
      const { browser, email } = await withSession('wrong-password', 'deleted')
      expect((await signIn(browser, email, 'wrong password')).status).toBe(401)
      expect(browser.cookie).not.toContain('better-auth.session_token=')
    })

    it('clears an expired session on /users/me', async () => {
      const { browser } = await withSession('signed-out', 'expired')
      expect((await browser.fetch('/users/me')).json.user).toBeNull()
      expect(browser.cookie).not.toContain('better-auth.session_token=')
    })

    it('signs in as the other user when the old session is due for renewal', async () => {
      const { browser } = await withSession('switching', 'due for renewal')
      expect((await signIn(browser, memberUser.email)).status).toBe(200)
      expect((await browser.fetch('/users/me')).json.user).toMatchObject({ email: memberUser.email })
    })

    it('clears the cookie on sign-out when the session is due for renewal', async () => {
      const { browser } = await withSession('leaving', 'due for renewal')
      expect((await browser.fetch('/auth/sign-out', { body: {} })).status).toBe(200)
      expect(browser.cookie).not.toContain('better-auth.session_token=')
    })

    it('delivers the renewed cookie on /auth/ok', async () => {
      expect((await anonymous.fetch('/auth/ok')).headers.getSetCookie()).toEqual([])
      const { browser } = await withSession('staying', 'due for renewal')
      const { status, headers } = await browser.fetch('/auth/ok')
      expect(status).toBe(200)
      expect(headers.getSetCookie()).toContainEqual(expect.stringMatching(/^better-auth\.session_token=.+;.*Max-Age=[1-9]/i))
    })
  })

  describe('access control', () => {
    it('shows a user only themselves, and an admin everyone', async () => {
      expect((await anonymous.fetch('/users')).status).toBe(403)
      expect((await member.fetch('/users')).json.docs.map((doc: { email: string }) => doc.email)).toEqual([memberUser.email])
      expect((await admin.fetch('/users')).json.totalDocs).toBe(await count('users'))
      expect((await member.fetch(`/users/${adminUser.id}`)).status).toBe(404)
    })

    it.each(['sessions', 'accounts', 'verifications', 'twoFactors', 'apikeys', 'passkeys', 'organizations', 'members'])(
      'keeps %s from everyone but admins, who cannot write to it either', async (slug) => {
        expect((await anonymous.fetch(`/${slug}`)).status).toBe(403)
        expect((await member.fetch(`/${slug}`)).status).toBe(403)
        expect((await admin.fetch(`/${slug}`)).status).toBe(200)
        expect((await admin.fetch(`/${slug}`, { body: { user: adminUser.id } })).status).toBe(403)
      })

    it('never sends secrets, not even to an admin', async () => {
      const sessions = (await admin.fetch('/sessions')).json.docs
      expect(sessions.length).toBeGreaterThan(0)
      for (const session of sessions) expect(session).not.toHaveProperty('token')
      const accounts = (await admin.fetch('/accounts')).json.docs
      expect(accounts.length).toBeGreaterThan(0)
      for (const account of accounts) expect(account).not.toHaveProperty('password')
    })

    it('checks the Local API too when a caller asks for it', async () => {
      const { user } = await site.payload.auth({ headers: new Headers({ cookie: member.cookie }) })
      await expect(site.payload.find({ collection: 'sessions', user, overrideAccess: false })).rejects.toMatchObject({ status: 403 })
      const own = await site.payload.find({ collection: 'users', user, overrideAccess: false })
      expect(own.docs.map((doc) => doc.email)).toEqual([memberUser.email])
    })

    it('keeps no copies of sessions, accounts or keys', () => {
      for (const slug of ['sessions', 'accounts', 'verifications', 'twoFactors', 'apikeys', 'passkeys']) {
        const { versions, flattenedFields } = site.payload.collections[slug].config
        expect(versions, slug).toBeFalsy()
        expect(flattenedFields.map((field) => field.name), slug).not.toContain('createdBy')
      }
    })
  })

  describe('API keys', () => {
    const create = (browser: Browser, permissions: Record<string, string[]>) =>
      browser.fetch('/auth/api-key/create', { body: { name: 'key', permissions } })

    it('are for admins to make', async () => {
      expect((await create(anonymous, { notes: ['read'] })).status).toBe(401)
      expect((await create(member, { notes: ['read'] })).status).toBe(403)
      expect((await member.fetch('/auth/api-key/list')).status).toBe(403)
    })

    it('open what their permissions say, and nothing else', async () => {
      const reader = await create(admin, { notes: ['read'] })
      expect(reader.status).toBe(200)
      const writer = (await create(admin, { notes: ['read', 'write'] })).json.key
      const nothing = (await create(admin, {})).json.key
      const as = (key: string) => ({ headers: { 'x-api-key': key } })

      expect((await anonymous.fetch('/notes')).status).toBe(403)
      expect((await anonymous.fetch('/notes', as('not-a-key'))).status).toBe(403)
      expect((await anonymous.fetch('/notes', as(nothing))).status).toBe(403)
      expect((await anonymous.fetch('/notes', as(reader.json.key))).status).toBe(200)
      expect((await anonymous.fetch('/notes', { ...as(reader.json.key), body: { title: 'no' } })).status).toBe(403)
      expect((await anonymous.fetch('/notes', { ...as(writer), body: { title: 'yes' } })).status).toBe(201)
      expect((await userOf(as(writer).headers))?.apiKeyScopes).toEqual(['notes:read', 'notes:write'])

      const { docs } = await site.payload.find({ collection: 'apikeys', limit: 100, depth: 0, overrideAccess: true })
      expect(docs.length).toBeGreaterThanOrEqual(3)
      expect(JSON.stringify(docs)).not.toContain(writer)
    })

    it('stop working when deleted, and when their uses run out', async () => {
      const { key, id } = (await create(admin, { notes: ['read'] })).json
      const headers = { 'x-api-key': key }
      expect((await anonymous.fetch('/notes', { headers })).status).toBe(200)
      await site.payload.update({ collection: 'apikeys', id, data: { remaining: 1 }, overrideAccess: true })
      expect((await anonymous.fetch('/notes', { headers })).status).toBe(200)
      expect((await anonymous.fetch('/notes', { headers })).status).toBe(403)

      const second = (await create(admin, { notes: ['read'] })).json
      expect((await admin.fetch('/auth/api-key/delete', { body: { keyId: second.id } })).status).toBe(200)
      expect((await anonymous.fetch('/notes', { headers: { 'x-api-key': second.key } })).status).toBe(403)
    })
  })

  it('exposes an organization only while the user is a member of it', async () => {
    const owner = site.browser()
    const user = await owner.signUp('owner')
    const { json: org } = await owner.fetch('/auth/organization/create', { body: { name: 'Org', slug: `org-${idType}` } })
    await owner.fetch('/auth/organization/set-active', { body: { organizationId: org.id } })
    const me = (await userOf({ cookie: owner.cookie }))!
    expect(String(me.activeOrganizationId)).toBe(String(org.id))
    expect(me.organizationRole).toBe('owner')

    const { json: { doc: note } } = await owner.fetch('/notes', { body: { title: 'draft' } })
    expect((await owner.fetch(`/notes/${note.id}`, { method: 'PATCH', body: { title: 'edited' } })).status).toBe(200)

    await site.payload.delete({ collection: 'members', where: { user: { equals: user.id } }, overrideAccess: true })
    const after = await userOf({ cookie: owner.cookie })
    expect(after).toMatchObject({ email: user.email })
    expect(after).not.toHaveProperty('activeOrganizationId')
    expect(after).not.toHaveProperty('organizationRole')
    expect((await owner.fetch(`/notes/${note.id}`, { method: 'PATCH', body: { title: 'again' } })).status).toBe(403)
  })

  it('asks for the second factor, and takes each backup code once', async () => {
    const browser = site.browser()
    const user = await browser.signUp('careful')
    const enabled = await browser.fetch('/auth/two-factor/enable', { body: { password: PASSWORD } })
    expect(enabled.status).toBe(200)
    const { totpURI, backupCodes } = enabled.json
    expect((await browser.fetch('/auth/two-factor/verify-totp', { body: { code: totpCode(totpURI) } })).status).toBe(200)
    expect((await browser.fetch('/users/me')).json.user.twoFactorEnabled).toBe(true)

    const signIn = async () => {
      const next = site.browser()
      const { json } = await next.fetch('/auth/sign-in/email', { body: { email: user.email, password: PASSWORD } })
      expect(json.twoFactorRedirect).toBe(true)
      // A password alone is not a session.
      expect((await next.fetch('/users/me')).json.user).toBeNull()
      return next
    }

    const withCode = await signIn()
    expect((await withCode.fetch('/auth/two-factor/verify-totp', { body: { code: '000000' } })).status).toBe(401)
    expect((await withCode.fetch('/auth/two-factor/verify-totp', { body: { code: totpCode(totpURI) } })).status).toBe(200)
    expect((await withCode.fetch('/users/me')).json.user.email).toBe(user.email)

    const withBackup = await signIn()
    expect((await withBackup.fetch('/auth/two-factor/verify-backup-code', { body: { code: backupCodes[0] } })).status).toBe(200)
    expect((await withBackup.fetch('/users/me')).json.user.email).toBe(user.email)
    const reused = await signIn()
    expect((await reused.fetch('/auth/two-factor/verify-backup-code', { body: { code: backupCodes[0] } })).status).toBe(401)
    expect((await reused.fetch('/users/me')).json.user).toBeNull()

    // New ones replace the old ones
    expect((await browser.fetch('/auth/two-factor/generate-backup-codes', { body: { password: 'wrong-password' } })).status).toBe(400)
    const { status, json: renewed } = await browser.fetch('/auth/two-factor/generate-backup-codes', { body: { password: PASSWORD } })
    expect(status).toBe(200)
    expect((await (await signIn()).fetch('/auth/two-factor/verify-backup-code', { body: { code: backupCodes[1] } })).status).toBe(401)
    expect((await (await signIn()).fetch('/auth/two-factor/verify-backup-code', { body: { code: renewed.backupCodes[0] } })).status).toBe(200)

    const twoFactors = (await admin.fetch('/twoFactors')).json.docs
    expect(twoFactors.length).toBeGreaterThan(0)
    for (const row of twoFactors) {
      expect(row).not.toHaveProperty('secret')
      expect(row).not.toHaveProperty('backupCodes')
    }
  })

  it('registers a passkey, signs in with it, and forgets it when deleted', async () => {
    const browser = site.browser()
    const user = await browser.signUp('passkey')
    const device = createPasskeyDevice(ORIGIN)

    const { json: creation } = await browser.fetch('/auth/passkey/generate-register-options')
    const registered = await browser.fetch('/auth/passkey/verify-registration', {
      body: { response: device.register(creation.challenge), name: 'Laptop' },
    })
    expect(registered.status).toBe(200)

    const signIn = async (tamper = false) => {
      const next = site.browser()
      const { json: request } = await next.fetch('/auth/passkey/generate-authenticate-options')
      const response = device.signIn(tamper ? 'AAAA' : request.challenge)
      const { status } = await next.fetch('/auth/passkey/verify-authentication', { body: { response } })
      return { status, user: (await next.fetch('/users/me')).json.user }
    }
    expect(await signIn()).toMatchObject({ status: 200, user: { email: user.email } })
    expect(await signIn(true)).toMatchObject({ user: null })

    // Only the owner sees and deletes it.
    expect((await browser.fetch('/auth/passkey/list-user-passkeys')).json).toHaveLength(1)
    expect((await member.fetch('/auth/passkey/list-user-passkeys')).json).toHaveLength(0)
    const { id } = registered.json
    expect((await member.fetch('/auth/passkey/delete-passkey', { body: { id } })).status).toBeGreaterThanOrEqual(400)
    expect(await count('passkeys', { user: { equals: user.id } })).toBe(1)
    expect((await browser.fetch('/auth/passkey/delete-passkey', { body: { id } })).status).toBe(200)
    expect((await signIn()).user).toBeNull()
  })
})
