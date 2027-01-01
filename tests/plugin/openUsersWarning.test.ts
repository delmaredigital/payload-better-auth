import type { BetterAuthOptions } from 'better-auth'
import { admin } from 'better-auth/plugins'
import { apiKey } from '@better-auth/api-key'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, type Access, type CollectionConfig, type Config, type Field, type Plugin } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  betterAuthStrategy, canUpdateOwnFields, createBetterAuthPlugin, isAdmin, isAdminField, isAdminOrSelf, isAuthenticated,
  isSessionUser, requirePermission,
} from '../../src/index.js'
import { onPayload4 } from '../setup/major.js'
import { warnAboutOpenRules } from '../../src/plugin/startupChecks.js'

const closed = { read: isAdminOrSelf(), create: isAdmin(), update: isAdmin(), delete: isAdmin() }
const role: Field = { name: 'role', type: 'text', defaultValue: 'user' }

/** What the plugin says at startup about a users collection with these rules, once Payload has finished the config. */
async function warnings(access: CollectionConfig['access'], fields: Field[] = [role], { plugins = [], ...config }: Partial<Config> = {}, options?: BetterAuthOptions) {
  const warn = vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {})
  const sanitized = await buildConfig({
    secret: 'secret',
    telemetry: false,
    admin: { importMap: { autoGenerate: false } },
    typescript: { autoGenerate: false },
    db: sqliteAdapter({ client: { url: ':memory:' } }),
    collections: [{ slug: 'users', auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] }, access, fields }],
    ...config,
    plugins: [createBetterAuthPlugin({ createAuth: () => ({}) }), ...plugins],
  })
  await warnAboutOpenRules({ config: sanitized, db: { defaultIDType: 'number' } } as never, options && { options })
  return warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('SECURITY')).join()
}

const ownRole = /change `role` on their own account/

describe('the warning about an open users collection', () => {
  afterEach(() => vi.restoreAllMocks())

  it('finds the rules that are missing', async () => {
    const all = await warnings({ read: isAdminOrSelf() })
    for (const problem of [ownRole, /change other users/, /delete other users/, /add users/]) expect(all).toMatch(problem)
    const update = await warnings({ ...closed, update: undefined })
    expect(update).toMatch(ownRole)
    expect(update).not.toMatch(/delete other users|add users/)
    expect(await warnings(undefined)).toContain('"users"')
  })

  it('finds a role people can change on themselves, however the rule is written', async () => {
    const wrapped: Access = (args) => isAdminOrSelf()(args)
    for (const update of [isAdminOrSelf(), isAuthenticated(), wrapped, async () => true]) {
      expect(await warnings({ ...closed, update })).toMatch(ownRole)
    }
    expect(await warnings({ ...closed, update: isAdminOrSelf() })).not.toMatch(/other users/)
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ type: 'tabs', tabs: [{ label: 'A', fields: [role] }] }])).toMatch(ownRole)
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ name: 'roles', type: 'json' }], { custom: { betterAuth: { roleField: 'roles' } } }))
      .toContain('`roles`')
    // Other people's email addresses are enough to take over their accounts.
    expect(await warnings({ ...closed, update: isAuthenticated() }, [{ ...role, access: { update: isAdminField() } } as Field])).toMatch(/other users/)
  })

  it('says nothing about rules that hold, or that it cannot judge', async () => {
    expect(await warnings(closed)).toBe('')
    expect(await warnings({ ...closed, update: canUpdateOwnFields() })).toBe('')
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ ...role, access: { update: isAdminField() } } as Field])).toBe('')
    expect(await warnings({ ...closed, create: () => true })).toBe('')
    expect(await warnings({ ...closed, update: ({ req }) => (req.user as unknown as { team: { lead: boolean } }).team.lead })).toBe('')
  })

  it('looks at the rules after every plugin has run', async () => {
    const setAccess = (access: CollectionConfig['access']): Plugin => (config) =>
      ({ ...config, collections: config.collections!.map((collection) => ({ ...collection, access })) })
    expect(await warnings(undefined, [role], { plugins: [setAccess(closed)] })).toBe('')
    expect(await warnings(closed, [role], { plugins: [setAccess({ ...closed, update: undefined })] })).toMatch(ownRole)
  })

  it('asks the sanitized version rule only when Users keeps versions', async () => {
    const users = { slug: 'users', auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] }, fields: [role] }
    async function message(versions: boolean, readVersions?: Access) {
      return warnings({}, [], { collections: [{ ...users, versions, access: { ...closed, ...(readVersions && { readVersions }) } }] })
    }
    expect(await message(false, () => true)).toBe('')
    expect(await message(true, () => true)).toContain('access.readVersions')
    expect(await message(true, isAdminOrSelf())).toContain('access.readVersions')
    expect(await message(true, ({ id }) => id === undefined)).toContain('access.readVersions')
    if (!onPayload4) {
      expect(await message(true, ({ id, req }) => id === req.user?.id)).toContain('access.readVersions')
    }
    expect(await message(true, isAdmin())).toBe('')
    expect((await message(true)).includes('access.readVersions')).toBe(!onPayload4)
  })

  it('identifies cross-collection operations and names the target slug in the fix', async () => {
    const users = { slug: 'staff', auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] }, fields: [role], versions: false }
    const customers = { slug: 'customers', auth: true, fields: [role] }
    const options = { userSlug: 'staff' }
    const access = { read: isAdminOrSelf(options), create: isAdmin(options), update: canUpdateOwnFields(options), delete: isAdmin(options) }
    const message = (rules: typeof access, multi = true) =>
      warnings({}, [], {
        admin: { user: 'staff' },
        collections: [{ ...users, fields: [{ ...role }], access: rules }, ...(multi ? [{ ...customers, fields: [{ ...role }] }] : [])],
      })
    expect(await message(access)).toBe('')
    const loose = { ...access, read: isAdminOrSelf(), update: canUpdateOwnFields(), delete: isAdmin() }
    const warning = await message(loose)
    expect(warning).toContain('"customers"')
    expect(warning).toContain('read, update, delete')
    expect(warning).toContain("userSlug: 'staff'")
    expect(await message(loose, false)).toBe('')
    expect(await message({ ...access, read: ({ req }) => ({ id: { equals: req.user?.id } }) }))
      .toContain('to use: read.')
  })

  it('checks configured login roles only when the other collection can supply them', async () => {
    const plugins: Plugin[] = [config => ({
      ...config, custom: { ...config.custom, betterAuth: { login: { requiredRole: ['editor', 'manager'], requireAllRoles: true } } },
    })]
    const scope = { userSlug: 'staff' }
    const staff: CollectionConfig = {
      slug: 'staff', fields: [role], auth: { strategies: [betterAuthStrategy()] }, versions: false,
      access: {
        create: isAdmin(scope), delete: isAdmin({ adminRoles: ['editor', 'manager'], requireAllRoles: true }),
        read: isAdminOrSelf(scope), update: canUpdateOwnFields(scope),
      },
    }
    const check = (fields: Field[]) => warnings({}, [], {
      plugins, admin: { user: 'staff' }, collections: [{ ...staff, fields: [{ ...role }] }, { slug: 'customers', auth: true, fields }],
    })
    expect(await check([])).toBe('')
    expect(await check([{ ...role }])).toBe('')
    expect(await check([{ name: 'role', type: 'json' }])).toContain('to use: delete.')
  })

  it('leaves collections alone that do not sign in with Better Auth', async () => {
    expect(await warnings(closed, [role], { collections: [{ slug: 'users', auth: true, fields: [] }] })).toBe('')
  })

  it('only probes a subscriber role when a field or strategy can supply one', async () => {
    const scope = { userSlug: 'staff' }
    const staff = {
      slug: 'staff', auth: { strategies: [betterAuthStrategy()] }, fields: [role], versions: false,
      access: { read: isAdminOrSelf(scope), update: canUpdateOwnFields(scope), create: isAdmin(), delete: isAdmin() },
    }
    const check = (auth: CollectionConfig['auth']) => warnings({}, [], {
      admin: { user: 'staff' }, collections: [staff, { slug: 'subscribers', auth, fields: [] }],
    })
    expect(await check(true)).toBe('')
    expect(await check({ strategies: [{ name: 'external', authenticate: async () => ({ user: null }) }] }))
      .toContain('to use: create, delete.')
  })
})

describe('the warning about Better Auth role input', () => {
  afterEach(() => vi.restoreAllMocks())

  const check = (options: BetterAuthOptions, roleField = 'role') =>
    warnings(closed, [role], { custom: { betterAuth: { roleField } } }, options)

  it('warns for an input field even when it overrides the admin plugin', async () => {
    for (const plugins of [[], [admin()]]) {
      const message = await check({ plugins, user: { additionalFields: { role: { type: 'string' } } } })
      expect(message).toContain('user.additionalFields.role')
      expect(message).toContain('input: false')
      expect(message).toMatch(/check who has the admin role/i)
    }
  })

  it('matches the stored role field and names the Better Auth field to fix', async () => {
    const options = { user: { additionalFields: { tier: { type: 'string', fieldName: 'siteRole', input: true } } } } as const
    expect(await check(options, 'siteRole')).toContain('user.additionalFields.tier')
    expect(await check(options, 'tier')).toBe('')
  })

  it('stays quiet for an absent or protected field, including the admin plugin default', async () => {
    expect(await check({})).toBe('')
    expect(await check({ plugins: [admin()] })).toBe('')
    expect(await check({ user: { additionalFields: { role: { type: 'string', input: false } } } })).toBe('')
  })
})

describe('the warning about rules that API keys and OAuth tokens pass', () => {
  afterEach(() => vi.restoreAllMocks())

  // What the README taught before 0.40.
  const byRole: Access = ({ req }) => (req.user as { role?: string } | null)?.role === 'admin'
  const old = { read: byRole, create: byRole, update: byRole, delete: byRole }
  const ownOrAdmin: Access = ({ req }) => byRole({ req } as never) || (req.user ? { id: { equals: req.user.id } } : false)
  const provider = { id: 'oauth-provider', options: {} }
  const keys = (options: Parameters<typeof apiKey>[0] = {}) => apiKey({ enableSessionForAPIKeys: true, ...options })

  async function tokenWarnings(
    collections: Record<string, CollectionConfig['access']>,
    plugins: unknown[] = [provider],
    roles: { custom?: Config['custom'] } = {}
  ) {
    const warn = vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {})
    const sanitized = await buildConfig({
      secret: 'secret',
      telemetry: false,
      admin: { importMap: { autoGenerate: false } },
      typescript: { autoGenerate: false },
      db: sqliteAdapter({ client: { url: ':memory:' } }),
      collections: Object.entries(collections).map(([slug, access]) => ({
        slug, access, fields: [role], ...(slug === 'users' && { auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] } }),
      })),
      ...roles,
    })
    await warnAboutOpenRules({ config: sanitized, db: { defaultIDType: 'text' } } as never, { options: { plugins } })
    return warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('without having any permission')).join()
  }

  it('finds the role check that sites copied from us, and what comes down to it', async () => {
    const all = await tokenWarnings({ users: old })
    expect(all).toContain('"users": read, create, update, delete')
    expect(all).toContain("an admin's OAuth access token can")
    expect(await tokenWarnings({ users: { ...closed, read: byRole } })).toContain('"users": read\n')
    expect(await tokenWarnings({ users: { ...closed, read: ownOrAdmin, update: ownOrAdmin } })).toContain('"users": read, update\n')
    expect(await tokenWarnings({ users: { ...closed, read: isAdmin(), delete: undefined } })).toContain('"users": delete\n')
  })

  it('looks at the other collections with accounts too, and only those', async () => {
    const users = { ...closed, read: isAdmin() }
    expect(await tokenWarnings({ users, sessions: old, posts: old })).toContain('"sessions": read, create, update, delete\n')
    expect(await tokenWarnings({ users, posts: old })).toBe('')
  })

  it('says nothing about rules that hold, or that let them in on purpose', async () => {
    const own: Access = (args) => byRole(args) && isSessionUser(args.req.user)
    expect(await tokenWarnings({ users: { read: own, create: own, update: own, delete: own } })).toBe('')
    expect(await tokenWarnings({ users: { ...closed, read: isAdminOrSelf({ allowTokens: true }) } })).toBe('')
    expect(await tokenWarnings({ users: { ...closed, read: requirePermission('users', 'read') } })).toBe('')
    expect(await tokenWarnings({ users: { ...closed, read: () => true } })).toBe('')
  })

  it('tries the role of the people who manage keys', async () => {
    const editor: Access = ({ req }) => (req.user as { role?: string } | null)?.role === 'chief'
    expect(await tokenWarnings({ users: { ...closed, read: editor } }, [provider], { custom: { betterAuth: { apiKeyRole: 'chief' } } })).toContain('"users": read')
  })

  it('is only for sites where a key or token signs someone in', async () => {
    for (const plugins of [[], [apiKey()], [{ id: 'oauth-provider', options: { disableJwtPlugin: true } }]]) {
      expect(await tokenWarnings({ users: old }, plugins)).toBe('')
    }
    for (const plugin of [
      keys(), keys({ apiKeyHeaders: 'x-partner-key' }),
      keys({ customAPIKeyGetter: ({ headers }) => headers?.get('authorization')?.replace('Bearer ', '') ?? null }),
    ]) {
      expect(await tokenWarnings({ users: old }, [plugin])).toContain("an admin's API key can")
    }
    expect(await tokenWarnings({ users: old }, [provider, keys()])).toContain('OAuth access token or API key')
  })
})
