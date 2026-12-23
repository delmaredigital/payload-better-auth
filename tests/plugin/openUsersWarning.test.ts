import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, type Access, type CollectionConfig, type Config, type Field, type Plugin } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  betterAuthStrategy, canUpdateOwnFields, createBetterAuthPlugin, isAdmin, isAdminField, isAdminOrSelf, isAuthenticated,
} from '../../src/index.js'
import { warnAboutOpenUsers } from '../../src/plugin/startupChecks.js'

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
  await warnAboutOpenUsers({ config: sanitized, db: { defaultIDType: 'number' } } as never)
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
