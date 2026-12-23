/**
 * Someone is banned while they are signed in, by whichever way. Better Auth ends their
 * sessions only when it does the banning.
 */
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { createRequire } from 'node:module'
import { parseCookies } from 'better-auth/cookies'
import { admin as adminPlugin, bearer } from 'better-auth/plugins'
import { withoutCachedSession } from '../../src/utils/ban.js'
import { oauthPlugins } from './oauthApp.js'
import type { CollectionBeforeChangeHook } from 'payload'
import { afterAll, describe, expect, it } from 'vitest'
import { getServerSession, getServerUser, isAdmin, isAdminOrSelf } from '../../src/index.js'
import { PASSWORD, startSite, type Browser, type IDType } from './site.js'

type Site = Awaited<ReturnType<typeof startSite>>
type User = { id: string; email: string }

const sites: Site[] = []
const start = async (...args: Parameters<typeof startSite>) => {
  const site = await startSite(...args)
  sites.push(site)
  const admin = site.browser()
  const adminUser = await admin.signUp('admin')
  let people = 0
  const person = async () => {
    const browser = site.browser()
    return { browser, user: await browser.signUp(`person-${++people}`) }
  }
  const sessions = async ({ id }: User) =>
    (await site.payload.count({ collection: 'sessions', where: { user: { equals: id } }, overrideAccess: true })).totalDocs
  return { site, admin, adminUser, person, sessions }
}
afterAll(() => Promise.all(sites.map((site) => site.payload.destroy())))

/** Everything that would show this browser as signed in to the site, and to Better Auth. */
async function signedIn(site: Site, browser: Pick<Browser, 'cookie' | 'fetch'>) {
  const headers = new Headers({ cookie: browser.cookie })
  return {
    payload: (await browser.fetch('/users/me')).json.user !== null && (await browser.fetch('/notes')).status === 200,
    session: (await getServerSession(site.payload, headers)) !== null,
    user: (await getServerUser(site.payload, headers)) !== null,
    betterAuth: (await browser.fetch('/auth/get-session')).json !== null,
  }
}
const everywhere = { payload: true, session: true, user: true, betterAuth: true }
const nowhere = { payload: false, session: false, user: false, betterAuth: false }

describe.each(['serial', 'uuid'] as IDType[])('a ban with %s ids', (idType) => {
  const ways: Record<string, (site: Site, admin: Browser, id: string) => Promise<unknown>> = {
    "Payload's API": (_, admin, id) => admin.fetch(`/users/${id}`, { method: 'PATCH', body: { banned: true } }),
    "Payload's API in bulk": (_, admin, id) => admin.fetch(`/users?where[id][in]=${id}`, { method: 'PATCH', body: { banned: true } }),
    'the Local API': (site, _, id) => site.payload.update({ collection: 'users', id, data: { banned: true }, overrideAccess: true }),
    'a hook of the site': (site, _, id) => site.payload.update({ collection: 'users', id, data: { name: 'spammer' }, overrideAccess: true }),
    'the database adapter': (site, _, id) => site.payload.db.updateOne({ collection: 'users', where: { id: { equals: id } }, data: { banned: true } }),
    'Better Auth': (_, admin, id) => admin.fetch('/auth/admin/ban-user', { body: { userId: String(id) } }),
  }
  const banSpammers: CollectionBeforeChangeHook = ({ data }) => (data.name === 'spammer' ? { ...data, banned: true } : data)

  it('signs them out everywhere, whoever sets it, and nobody else', async () => {
    const { site, admin, person, sessions } = await start(idType, { plugins: [adminPlugin()], usersHooks: { beforeChange: [banSpammers] } })
    const other = await person()
    for (const [way, ban] of Object.entries(ways)) {
      const { browser, user } = await person()
      expect(await signedIn(site, browser), way).toEqual(everywhere)
      await ban(site, admin, user.id)
      expect(await sessions(user), way).toBe(0)
      expect(await signedIn(site, browser), way).toEqual(nowhere)
      expect((await browser.fetch('/auth/update-user', { body: { name: 'Still here' } })).status, way).toBe(401)
    }
    expect(await signedIn(site, other.browser)).toEqual(everywhere)
    expect(await signedIn(site, admin)).toEqual(everywhere)
  }, 120_000)
})

describe('a ban', () => {
  it('counts at once, though the cookie holds an older copy of the user', async () => {
    const { site, admin, person } = await start('serial', {
      plugins: [adminPlugin(), bearer(), ...oauthPlugins()], session: { cookieCache: { enabled: true, maxAge: 300 } },
    })
    const { browser, user } = await person()
    const other = await person()
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { role: 'admin' } })
    expect((await browser.fetch('/auth/get-session?disableCookieCache=true')).json.user.role).toBe('admin')
    expect(await signedIn(site, browser)).toEqual(everywhere)
    expect(browser.cookie).toContain('session_data')
    const cookie = browser.cookie

    const requests: Array<[string, object?]> = [
      ['/auth/update-user', { name: 'Still here' }],
      ['/auth/update-session', {}],
      ['/auth/organization/create', { name: 'Org', slug: 'org' }],
      ['/auth/organization/list'],
      ['/auth/list-accounts'],
      ['/auth/api-key/create', { name: 'key' }],
      ['/auth/api-key/list'],
      ['/auth/api-key/delete', { keyId: '1' }],
      ['/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another long password' }],
      ['/auth/passkey/delete-passkey', { id: '1' }],
      ['/auth/oauth2/create-client', { redirect_uris: ['https://app.example/callback'] }],
      ['/auth/oauth2/get-clients'],
      ['/auth/token'],
      ['/auth/admin/list-users?limit=5'],
      ['/auth/admin/set-role', { userId: String(other.user.id), role: 'admin' }],
    ]
    for (const [path, body] of requests) expect((await site.browser().fetch(path, { ...(body && { body }), headers: { cookie } })).status, path).not.toBe(401)

    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { banned: true } })
    const token = decodeURIComponent(/session_token=([^;]+)/.exec(cookie)![1])
    for (const [path, body] of requests) {
      for (const extra of [{}, { authorization: `Bearer ${token}` }]) {
        const { status, headers } = await site.browser().fetch(path, { ...(body && { body }), headers: { cookie, ...extra } })
        expect(status, path).toBe(401)
        expect(headers.getSetCookie().filter((set) => !/max-age=0/i.test(set)), path).toEqual([])
      }
    }
    const old = { cookie, fetch: (path: string) => site.browser().fetch(path, { headers: { cookie } }) }
    expect(await signedIn(site, old)).toEqual(nowhere)
    expect(await signedIn(site, admin)).toEqual(everywhere)
  }, 60_000)

  it('takes only the cached session out of the cookies, whatever that is called', async () => {
    const make = (options: BetterAuthOptions) => betterAuth({ baseURL: 'https://site.example', secret: 'x'.repeat(40), ...options })
    const cookieCache = { session: { cookieCache: { enabled: true } } }
    const bans = { plugins: [adminPlugin()] }
    const sent = async (options: BetterAuthOptions, cookie: string) => (await withoutCachedSession(make(options), new Headers({ cookie, accept: 'x' }))).get('cookie')

    const usual = 'a=b=c; __Secure-better-auth.session_token=t.s; __Secure-better-auth.session_data=x; __Secure-better-auth.session_data.0=y; __Secure-better-auth.session_data.1=z; session_data_of_mine=1'
    expect(await sent({ ...bans, ...cookieCache }, usual)).toBe('a=b=c; __Secure-better-auth.session_token=t.s; session_data_of_mine=1')
    const named = { ...bans, ...cookieCache, advanced: { cookies: { session_data: { name: 'cache' } }, useSecureCookies: false } }
    expect(await sent(named, 'cache.0=x;cache=y; cached=1')).toBe('cached=1')
    const router = createRequire(createRequire(import.meta.url).resolve('better-auth')).resolve('better-call')
    const { parseCookies: parseCookiesOfRouter } = await import(router) as { parseCookies: typeof parseCookies }
    // Better Auth's own readers, on what is left of cookies that are written in unusual ways.
    const auth = make({ ...bans, ...cookieCache, advanced: { useSecureCookies: false } })
    const name = (await auth.$context).authCookies.sessionData.name
    for (const [before, after] of [[' ', ' '], ['\t', '\t'], ['\u00a0', '\u00a0'], ['', ' \t'], ['bare; ', '']]) {
      for (const value of ['x', '"x"', '" x ; y"', '%22x']) {
        for (const suffix of ['', '.0', '.12']) {
          const cookie = `kept="1";${before}${name}${suffix}${after}=${value};${name}${suffix}=again; last=2`
          const left = (await withoutCachedSession(auth, new Headers({ cookie }))).get('cookie')!
          for (const parse of [parseCookies, parseCookiesOfRouter]) {
            const has = (header: string) => [...parse(header).keys()].some((key) => key.startsWith(name))
            expect([has(cookie), has(left)], cookie).toEqual([true, false])
            expect([parse(left).get('kept'), parse(left).get('last')]).toEqual(['1', '2'])
          }
        }
      }
    }
    expect(await sent(bans, usual)).toBe(usual)
    expect(await sent(cookieCache, usual)).toBe(usual)
  })

  it.each([true, false])('ends sessions in a secondary storage (and in the database: %s)', async (storeSessionInDatabase) => {
    const stored = new Map<string, string>()
    const { site, admin, person } = await start('serial', {
      plugins: [adminPlugin()], session: { storeSessionInDatabase },
      secondaryStorage: { get: (key) => stored.get(key) ?? null, set: (key, value) => { stored.set(key, value) }, delete: (key) => { stored.delete(key) } },
    })
    const { browser, user } = await person()
    const other = await person()
    expect(await signedIn(site, browser)).toEqual(everywhere)
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { banned: true } })
    const { cookie } = browser
    expect(await signedIn(site, browser)).toEqual(nowhere)
    expect((await site.browser().fetch('/auth/update-user', { headers: { cookie }, body: { name: 'Still here' } })).status).toBe(401)
    expect(await signedIn(site, other.browser)).toEqual(everywhere)
    expect(await signedIn(site, admin)).toEqual(everywhere)
  }, 60_000)

  it('starts again when its end moves, which ends sessions too', async () => {
    const { site, person, sessions } = await start('serial', { plugins: [adminPlugin()] })
    const { browser, user } = await person()
    const set = (data: object) => site.payload.db.updateOne({ collection: 'users', id: user.id, data })
    await set({ banned: true, banExpires: new Date(Date.now() - 1000).toISOString() })
    expect(await sessions(user)).toBe(1)
    await set({ banExpires: new Date(Date.now() + 1e7).toISOString() })
    expect(await sessions(user)).toBe(0)
    expect(await signedIn(site, browser)).toEqual(nowhere)
  }, 60_000)

  it('that has ended, or is lifted, is none', async () => {
    const { site, admin, person, sessions } = await start('serial', { plugins: [adminPlugin()] })
    const { browser, user } = await person()
    const set = (data: object) => admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: data })
    expect((await set({ banned: true, banExpires: new Date(Date.now() - 1000).toISOString() })).status).toBe(200)
    expect(await sessions(user)).toBe(1)
    expect(await signedIn(site, browser)).toEqual(everywhere)

    const signIn = async () => (await browser.fetch('/auth/sign-in/email', { body: { email: user.email, password: 'correct horse battery staple' } })).status
    await set({ banned: true, banExpires: null })
    expect(await signIn()).toBe(403)
    await set({ banned: false })
    expect(await signIn()).toBe(200)
    expect(await signedIn(site, browser)).toEqual(everywhere)

    await admin.fetch('/auth/admin/ban-user', { body: { userId: String(user.id) } })
    expect(await signIn()).toBe(403)
    expect((await admin.fetch('/auth/admin/unban-user', { body: { userId: String(user.id) } })).status).toBe(200)
    expect(await signIn()).toBe(200)
    expect(await signedIn(site, browser)).toEqual(everywhere)
  }, 60_000)

  it.each(['serial', 'uuid'] as IDType[])('leaves an administrator who signs in as someone alone, unless one of the two is banned (%s ids)', async (idType) => {
    const { site, admin, adminUser, person, sessions } = await start(idType, { plugins: [adminPlugin()] })
    const second = await person()
    const { user } = await person()
    await admin.fetch(`/users/${second.user.id}`, { method: 'PATCH', body: { role: 'admin' } })
    const impersonate = async (browser: Browser) => (await browser.fetch('/auth/admin/impersonate-user', { body: { userId: String(user.id) } })).status

    expect(await impersonate(second.browser)).toBe(200)
    expect((await second.browser.fetch('/users/me')).json.user.email).toBe(user.email)
    expect(await signedIn(site, second.browser)).toEqual(everywhere)
    // Something else about them changes meanwhile.
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { name: 'Renamed' } })
    expect(await signedIn(site, second.browser)).toEqual(everywhere)
    expect((await second.browser.fetch('/auth/admin/stop-impersonating', { method: 'POST', body: {} })).status).toBe(200)
    expect((await second.browser.fetch('/users/me')).json.user.email).toBe(second.user.email)

    expect(await impersonate(second.browser)).toBe(200)
    await admin.fetch(`/users/${second.user.id}`, { method: 'PATCH', body: { banned: true } })
    expect(await signedIn(site, second.browser)).toEqual(nowhere)
    expect((await second.browser.fetch('/auth/update-user', { body: { name: 'Still here' } })).status).toBe(401)
    expect(await sessions(second.user)).toBe(0)
    // The one that the user opened themselves goes on.
    expect(await sessions(user)).toBe(1)

    expect(await impersonate(admin)).toBe(200)
    await site.payload.update({ collection: 'users', id: user.id, data: { banned: true }, overrideAccess: true })
    expect(await signedIn(site, admin)).toEqual(nowhere)
    expect((await site.payload.findByID({ collection: 'users', id: adminUser.id, overrideAccess: true }) as { banned?: boolean }).banned).toBeFalsy()
  }, 60_000)

  it('and the end of the sessions are undone together', async () => {
    const { site, person, sessions } = await start('serial', {
      plugins: [adminPlugin()], transactions: true,
      usersHooks: { afterChange: [({ doc }) => { if (doc.banned) throw new Error('Not today') }] },
    })
    const { browser, user } = await person()
    await expect(site.payload.update({ collection: 'users', id: user.id, data: { banned: true }, overrideAccess: true })).rejects.toThrow('Not today')
    expect(await sessions(user)).toBe(1)
    expect(await signedIn(site, browser)).toEqual(everywhere)
  }, 60_000)

  it('means nothing to a site without the admin plugin', async () => {
    const { site, person, sessions } = await start('serial', {
      usersFields: [{ name: 'banned', type: 'checkbox' }],
      usersAccess: { read: isAdminOrSelf(), create: isAdmin(), update: isAdmin(), delete: isAdmin() },
    })
    const { browser, user } = await person()
    await site.payload.update({ collection: 'users', id: user.id, data: { banned: true }, overrideAccess: true })
    expect(await sessions(user)).toBe(1)
    expect(await signedIn(site, browser)).toEqual(everywhere)
  }, 60_000)
})
