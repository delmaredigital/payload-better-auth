import { apiKey } from '@better-auth/api-key'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, type Access, type CollectionConfig, type Config, type Field, type Plugin } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  betterAuthStrategy, canUpdateOwnFields, createBetterAuthPlugin, isAdmin, isAdminField, isAdminOrSelf, isAuthenticated,
  isSessionUser, requirePermission,
} from '../../src/index.js'
import { warnAboutOpenRules } from '../../src/plugin/startupChecks.js'

const closed = { create: isAdmin(), update: isAdmin(), delete: isAdmin() }
const role: Field = { name: 'role', type: 'text', defaultValue: 'user' }

/** What the plugin says at startup about a users collection with these rules, once Payload has finished the config. */
async function warnings(access: CollectionConfig['access'], fields: Field[] = [role], { plugins = [], ...config }: Partial<Config> = {}) {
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
  await warnAboutOpenRules({ config: sanitized, db: { defaultIDType: 'number' } } as never)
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

  it('leaves collections alone that do not sign in with Better Auth', async () => {
    expect(await warnings(closed, [role], { collections: [{ slug: 'users', auth: true, fields: [] }] })).toBe('')
  })
})

describe('the warning about rules that API keys and OAuth tokens pass', () => {
  afterEach(() => vi.restoreAllMocks())

  // What the README taught before 0.15.2.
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
