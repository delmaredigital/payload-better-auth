/**
 * Someone is banned while they are signed in, by whichever way. Better Auth ends their
 * sessions only when it does the banning, so the plugin asks at every request.
 */
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { createRequire } from 'node:module'
import { parseCookies } from 'better-auth/cookies'
import { admin as adminPlugin, bearer } from 'better-auth/plugins'
import { withoutBannedSession } from '../../src/utils/ban.js'
import { oauthPlugins } from './oauthApp.js'
import type { CollectionBeforeChangeHook } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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

  it.each([false, true])('signs them out everywhere, whoever sets it, and nobody else (direct handler = %s)', async directHandler => {
    const { site, admin, person, sessions } = await start(idType, { directHandler, plugins: [adminPlugin()], usersHooks: { beforeChange: [banSpammers] } })
    const other = await person()
    for (const [way, ban] of Object.entries(ways)) {
      const { browser, user } = await person()
      expect(await signedIn(site, browser), way).toEqual(everywhere)
      await ban(site, admin, user.id)
      expect(await sessions(user), way).toBe(way === 'Better Auth' ? 0 : 1)
      expect(await signedIn(site, browser), way).toEqual(nowhere)
      expect((await browser.fetch('/auth/update-user', { body: { name: 'Still here' } })).status, way).toBe(401)
    }
    expect(await signedIn(site, other.browser)).toEqual(everywhere)
    expect(await signedIn(site, admin)).toEqual(everywhere)
  }, 120_000)
})

describe('a site with the session cookie cache', () => {
  let cached: Awaited<ReturnType<typeof start>>
  const startCached = (directHandler = false) => start('serial', {
    directHandler, cookies: { session_token: { name: 'site.1' }, session_data: { name: 'site.2' }, account_data: { name: 'site' } },
    plugins: [adminPlugin(), bearer(), ...oauthPlugins()], session: { cookieCache: { enabled: true, maxAge: 300 } },
  })
  beforeAll(async () => { cached = await startCached() })

  const tokenOnly = (browser: Browser) => ({ cookie: browser.cookie.split('; ').find((cookie) => cookie.startsWith('site.1='))! })

  it('delivers the renewed site.1 token alongside the site.2 cache', async () => {
    const { site, person } = cached
    const { browser, user } = await person()
    await site.payload.update({
      collection: 'sessions', where: { user: { equals: user.id } },
      data: { expiresAt: new Date(Date.now() + 60_000).toISOString() }, overrideAccess: true,
    })
    const { status, headers } = await browser.fetch('/auth/get-session', { headers: tokenOnly(browser) })
    expect(status).toBe(200)
    expect(headers.getSetCookie().map((line) => line.split('=', 1)[0]).sort()).toEqual(['site.1', 'site.2'])
  })

  it('keeps only the new account’s cache when the old one needs numbered cookies', async () => {
    const { site, adminUser, person } = cached
    const { browser, user } = await person()
    await site.payload.update({ collection: 'users', id: user.id, data: { name: 'x'.repeat(6000) }, overrideAccess: true })

    // The short-lived cache has gone, but the session token is still in the browser.
    const headers = tokenOnly(browser)
    const probe = await site.browser().fetch('/auth/ok', { headers })
    expect(probe.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^site\.2\.1=./))

    const next = site.browser()
    const signIn = await next.fetch('/auth/sign-in/email', { headers, body: { email: adminUser.email, password: PASSWORD } })
    expect(signIn.status).toBe(200)
    expect(next.cookie).toContain('site.2=')
    expect(next.cookie.match(/site\.2\.\d+=/g)).toBeNull()
    expect((await next.fetch('/users/me')).json.user.email).toBe(adminUser.email)
  })

  it.each([false, true])('counts a ban at once, though the cookie holds an older copy of the user (direct handler = %s)', async directHandler => {
    const { site, admin, person } = directHandler ? await startCached(true) : cached
    const { browser, user } = await person()
    const other = await person()
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { role: 'admin' } })
    expect((await browser.fetch('/auth/get-session?disableCookieCache=true')).json.user.role).toBe('admin')
    expect(await signedIn(site, browser)).toEqual(everywhere)
    expect(browser.cookie).toContain('site.2=')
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
    const token = decodeURIComponent(/site\.1=([^;]+)/.exec(cookie)![1])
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

    // Better Auth's own ban deletes the session, and the cache doesn't know.
    const { browser: third, user: thirdUser } = await person()
    await third.fetch('/auth/get-session')
    await admin.fetch('/auth/admin/ban-user', { body: { userId: String(thirdUser.id) } })
    expect((await third.fetch('/auth/update-user', { body: { name: 'Still here' } })).status).toBe(401)
  }, 60_000)
})

describe('a ban', () => {
  it("takes only the session out of the cookies, whatever that is called, and only a banned person's", async () => {
    const banned = { id: 1, banned: true }
    const make = async (options: BetterAuthOptions, user: object = banned) => {
      const auth = betterAuth({ baseURL: 'https://site.example', secret: 'x'.repeat(40), ...options })
      const getSession = vi.fn(async () => ({ user: { id: 1 }, session: {} }))
      const find = vi.fn(async () => ({ docs: [user] }))
      const left = async (cookie: string) => (await withoutBannedSession(
        { find } as never, { $context: auth.$context, options: auth.options, api: { getSession } }, new Headers({ cookie, accept: 'x' })
      )).get('cookie')!
      return { auth, find, getSession, left }
    }
    const bans = { plugins: [adminPlugin()] }
    const usual = 'a=b=c; __Secure-better-auth.session_token=t.s; __Secure-better-auth.session_data=x; __Secure-better-auth.session_data.0=y; __Secure-better-auth.session_data.1=z; session_data_of_mine=1'
    expect(await (await make(bans)).left(usual)).toBe('a=b=c; session_data_of_mine=1')
    expect(await (await make(bans, { id: 1, banned: false })).left(usual)).toBe(usual)
    const named = { ...bans, advanced: { cookies: { session_data: { name: 'cache' }, session_token: { name: 'me' } }, useSecureCookies: false } }
    expect(await (await make(named)).left('me=1; cache.0=x;cache=y; cached=1')).toBe('cached=1')
    // A site that can't ban anyone is asked nothing.
    const plain = await make({})
    expect(await plain.left(usual)).toBe(usual)
    expect([plain.find, plain.getSession].map((ask) => ask.mock.calls.length)).toEqual([0, 0])

    // Better Auth's own readers, on what is left of cookies that are written in unusual ways.
    const router = createRequire(createRequire(import.meta.url).resolve('better-auth')).resolve('better-call')
    const { parseCookies: parseCookiesOfRouter } = await import(router) as { parseCookies: typeof parseCookies }
    const { auth, left } = await make({ ...bans, advanced: { useSecureCookies: false } })
    const { sessionData, sessionToken } = (await auth.$context).authCookies
    for (const [before, after] of [[' ', ' '], ['\t', '\t'], ['\u00a0', '\u00a0'], ['', ' \t'], ['bare; ', '']]) {
      for (const value of ['x', '"x"', '" x ; y"', '%22x']) {
        for (const name of [sessionToken.name, sessionData.name, `${sessionData.name}.0`, `${sessionData.name}.12`]) {
          const cookie = `kept="1";${before}${name}${after}=${value};${name}=again; last=2`
          const rest = await left(cookie)
          for (const parse of [parseCookies, parseCookiesOfRouter]) {
            expect([parse(cookie).has(name), parse(rest).has(name)], cookie).toEqual([true, false])
            expect([parse(rest).get('kept'), parse(rest).get('last')]).toEqual(['1', '2'])
          }
        }
      }
    }
  })

})

describe.each([false, true])('banned HTTP sessions with a direct mount = %s', directHandler => {
  it('lets their browser sign out, and sign in as someone else', async () => {
    const { site, admin, person, sessions } = await start('serial', { directHandler, plugins: [adminPlugin()] })
    const { browser, user } = await person()
    const other = await person()
    await admin.fetch(`/users/${user.id}`, { method: 'PATCH', body: { banned: true } })
    expect(await signedIn(site, browser)).toEqual(nowhere)
    expect((await browser.fetch('/auth/sign-in/email', { body: { email: other.user.email, password: PASSWORD } })).status).toBe(200)
    expect((await browser.fetch('/users/me')).json.user.email).toBe(other.user.email)

    const { browser: second, user: secondUser } = await person()
    await admin.fetch(`/users/${secondUser.id}`, { method: 'PATCH', body: { banned: true } })
    expect((await second.fetch('/auth/sign-out', { body: {} })).status).toBe(200)
    expect(second.cookie).toBe('')
    expect(await sessions(secondUser)).toBe(0)
  }, 60_000)

  it.each([true, false])('counts for sessions in a secondary storage (and in the database: %s)', async (storeSessionInDatabase) => {
    const stored = new Map<string, string>()
    const { site, admin, person } = await start('serial', {
      directHandler, plugins: [adminPlugin()], session: { storeSessionInDatabase },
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

  it('starts again when its end moves, and so does the session', async () => {
    const { site, person } = await start('serial', { directHandler, plugins: [adminPlugin()] })
    const { browser, user } = await person()
    const set = (data: object) => site.payload.db.updateOne({ collection: 'users', id: user.id, data })
    await set({ banned: true, banExpires: new Date(Date.now() - 1000).toISOString() })
    expect(await signedIn(site, browser)).toEqual(everywhere)
    await set({ banExpires: new Date(Date.now() + 1e7).toISOString() })
    expect(await signedIn(site, browser)).toEqual(nowhere)
    await set({ banned: false })
    expect(await signedIn(site, browser)).toEqual(everywhere)
  }, 60_000)

  it('that has ended, or is lifted, is none', async () => {
    const { site, admin, person, sessions } = await start('serial', { directHandler, plugins: [adminPlugin()] })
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
    const { site, admin, adminUser, person, sessions } = await start(idType, { directHandler, plugins: [adminPlugin()] })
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

    expect(await impersonate(admin)).toBe(200)
    await site.payload.update({ collection: 'users', id: user.id, data: { banned: true }, overrideAccess: true })
    expect(await signedIn(site, admin)).toEqual(nowhere)
    expect((await site.payload.findByID({ collection: 'users', id: adminUser.id, overrideAccess: true }) as { banned?: boolean }).banned).toBeFalsy()
  }, 60_000)

  it('means nothing to a site without the admin plugin', async () => {
    const { site, person, sessions } = await start('serial', {
      directHandler, usersFields: [{ name: 'banned', type: 'checkbox' }],
      usersAccess: { read: isAdminOrSelf(), create: isAdmin(), update: isAdmin(), delete: isAdmin() },
    })
    const { browser, user } = await person()
    await site.payload.update({ collection: 'users', id: user.id, data: { banned: true }, overrideAccess: true })
    expect(await sessions(user)).toBe(1)
    expect(await signedIn(site, browser)).toEqual(everywhere)
  }, 60_000)
})
