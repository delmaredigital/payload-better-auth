import type { Config } from 'payload'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@payloadcms/ui/shared', () => ({ getVisibleEntities: () => ({ collections: [], globals: [] }) }))
vi.mock('@payloadcms/ui', () => ({ SetStepNav: () => null }))
const { loginUrlFor, renderSecurityView } = await import('../../src/components/management/views/securityView.js')
const { credentialFields } = await import('../../src/utils/credential.js')
const { adminRedirect } = await import('../../src/utils/loginRedirect.js')
const { createBetterAuthPlugin } = await import('../../src/plugin/index.js')
const { betterAuthCollections } = await import('../../src/index.js')
const { twoFactor } = await import('better-auth/plugins')

const config = (admin: string, login = '/login') => ({ admin: { routes: { login } }, routes: { admin } })

describe('a security page for someone who is signed out', () => {
  it.each([
    ['/admin', '/admin/login?redirect=%2Fadmin%2Fsecurity%2Fapi-keys%3Ftab%3Done%2Btwo', '/admin/security/api-keys?tab=one+two'],
    ['/', '/login?redirect=%2Fsecurity%2Fapi-keys%3Ftab%3Done%2Btwo', '/security/api-keys?tab=one+two'],
  ])('leads to the login and back (admin panel at %s)', (admin, url, back) => {
    expect(loginUrlFor(config(admin), { segments: ['security', 'api-keys'] }, { tab: 'one two' })).toBe(url)
    const { searchParams } = new URL(url, 'https://site.example')
    expect(adminRedirect(searchParams.get('redirect'), { admin }, 'https://site.example')).toBe(back)
  })

  const render = async (user: object | null) => {
    const left = new Error('left the page')
    const redirect = vi.fn(() => { throw left }) as unknown as (url: string) => never
    const content = vi.fn()
    const req = { user, i18n: { t: (key: string) => key }, payload: { config: config('/admin') } }
    const props = { initPageResult: { req, permissions: { canAccessAdmin: true } }, params: Promise.resolve({ segments: ['security'] }) }
    const page = await renderSecurityView(props as never, (() => null) as never, redirect, content, { title: 'API Keys' }).catch((error) => {
      if (error !== left) throw error
    })
    expect(content).not.toHaveBeenCalled()
    return { page, redirect }
  }

  it('redirects on the server, before anything is shown', async () => {
    expect((await render(null)).redirect).toHaveBeenCalledWith('/admin/login?redirect=%2Fadmin%2Fsecurity')
  })

  it('still refuses an API key there, instead of sending it to the login', async () => {
    const { page, redirect } = await render({ id: 1, ...credentialFields({ kind: 'apiKey', scopes: ['posts:read'] }) })
    expect(redirect).not.toHaveBeenCalled()
    expect(JSON.stringify(page)).toContain('error:unauthorizedAdmin')
  })
})

it('names the page in the breadcrumb', async () => {
  const req = { user: { id: 1 }, i18n: {}, payload: { config: config('/admin') } }
  const page = await renderSecurityView({ initPageResult: { req, permissions: { canAccessAdmin: true } } } as never, (() => null) as never, vi.fn() as never, () => null, { title: 'API Keys' })
  expect(JSON.stringify(page)).toContain('"nav":[{"label":"API Keys"}]')
})

describe('the fields and lists in the admin panel', () => {
  const betterAuthOptions = { plugins: [twoFactor()] }
  const users = { slug: 'users', auth: { disableLocalStrategy: true as const }, fields: [{ name: 'name', type: 'text' as const }] }
  const built = async () => {
    const withTables = await betterAuthCollections({ betterAuthOptions })({ collections: [users] } as unknown as Config)
    return createBetterAuthPlugin({ createAuth: vi.fn(), admin: { betterAuthOptions } })(withTables)
  }

  it('shows twoFactorEnabled only on the page of someone else, where nothing else says it', async () => {
    const field = (await built()).collections!.find(({ slug }) => slug === 'users')!.fields.find((f) => 'name' in f && f.name === 'twoFactorEnabled') as any
    const shown = (id: unknown, user: unknown) => field.admin.condition({ id }, {}, { user })
    expect([shown(1, { id: 1 }), shown('1', { id: 1 }), shown(2, { id: 1 }), shown(1, null)]).toEqual([false, false, true, true])
    expect(field.admin.readOnly).toBe(true)
  })

  it("leaves a required field of the site's own as it is: a condition would make its column optional", async () => {
    const own = (required: boolean) => ({ name: 'twoFactorEnabled', type: 'checkbox' as const, required, defaultValue: false })
    const conditionOf = async (required: boolean) => {
      const withTables = await betterAuthCollections({ betterAuthOptions })({ collections: [{ ...users, fields: [own(required)] }] } as unknown as Config)
      const { collections } = await createBetterAuthPlugin({ createAuth: vi.fn(), admin: { betterAuthOptions } })(withTables)
      const field = collections!.find(({ slug }) => slug === 'users')!.fields.find((f) => 'name' in f && f.name === 'twoFactorEnabled') as any
      return field.admin?.condition
    }
    expect(await conditionOf(true)).toBeUndefined()
    expect(await conditionOf(false)).toBeTypeOf('function')
  })

  it('says whose session it is first, and nothing about schemas', async () => {
    const { collections } = await built()
    expect(collections!.find(({ slug }) => slug === 'sessions')!.admin!.defaultColumns).toEqual(['user', 'userAgent', 'ipAddress', 'expiresAt'])
    expect(JSON.stringify(collections)).not.toMatch(/Auto-(generated|added)/)
  })
})
