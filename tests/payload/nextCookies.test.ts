import { createRequire } from 'node:module'
import { nextCookies } from 'better-auth/next-js'
import { afterEach, expect, it, vi } from 'vitest'
import { startSite } from './site.js'

afterEach(() => vi.restoreAllMocks())

it('leaves a due session alone in a form-state action with nextCookies()', async () => {
  // Better Auth loads Next's CommonJS exports through a native dynamic import.
  const next = createRequire(import.meta.url)('next/headers.js')
  const setCookie = vi.fn()
  vi.spyOn(next, 'headers').mockResolvedValue(new Headers({ 'next-action': 'form-state' }))
  vi.spyOn(next, 'cookies').mockResolvedValue({ set: setCookie })
  const site = await startSite('serial', { plugins: [nextCookies()], session: { updateAge: 0 } })
  try {
    const browser = site.browser()
    const { email, id } = await browser.signUp('editor')
    const where = { user: { equals: id } }
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    await site.payload.update({ collection: 'sessions', where, data: { expiresAt }, overrideAccess: true })

    setCookie.mockClear()
    const headers = new Headers({ cookie: browser.cookie })
    const read = await site.payload.auth({ headers })
    expect(read.user?.email).toBe(email)
    expect(read.responseHeaders?.getSetCookie() ?? []).toEqual([])
    expect(setCookie).not.toHaveBeenCalled()
    const { docs } = await site.payload.find({ collection: 'sessions', where, overrideAccess: true })
    expect(docs[0].expiresAt).toBe(expiresAt)

    // The same session renews when Payload can send headers, and Next observes the write.
    const renewed = await site.payload.auth({ headers, canSetHeaders: true })
    expect(renewed.responseHeaders?.getSetCookie()).toContainEqual(expect.stringMatching(/^better-auth\.session_token=/))
    expect(setCookie).toHaveBeenCalledWith('better-auth.session_token', expect.any(String), expect.anything())
  } finally { await site.payload.destroy() }
})
