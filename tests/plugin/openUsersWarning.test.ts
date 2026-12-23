import type { CollectionConfig, Config, Field } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  betterAuthStrategy, canUpdateOwnFields, createBetterAuthPlugin, isAdmin, isAdminField, isAdminOrSelf, isAuthenticated,
} from '../../src/index.js'

const closed = { create: isAdmin(), update: isAdmin(), delete: isAdmin() }
const role: Field = { name: 'role', type: 'text' }

/** What the plugin says at startup about a users collection with these rules. */
async function warnings(access: CollectionConfig['access'], fields: Field[] = [role], config: Partial<Config> = {}) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await createBetterAuthPlugin({ createAuth: () => ({}) })({
    collections: [{ slug: 'users', auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] }, access, fields }],
    ...config,
  } as Config)
  return warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('SECURITY')).join()
}

describe('the warning about an open users collection', () => {
  afterEach(() => vi.restoreAllMocks())

  it('names the rules that are missing', async () => {
    expect(await warnings({ read: isAdminOrSelf() })).toMatch(/no rule for `access.create`, `access.update`, `access.delete`/)
    expect(await warnings({ ...closed, update: undefined })).toMatch(/no rule for `access.update`, so/)
    expect(await warnings(undefined)).toContain('"users"')
  })

  it('names a role people can change on themselves', async () => {
    for (const update of [isAdminOrSelf(), isAuthenticated()]) {
      expect(await warnings({ ...closed, update })).toMatch(/`role` has no `access.update`/)
    }
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ type: 'tabs', tabs: [{ label: 'A', fields: [role] }] }])).toContain('`role`')
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ name: 'roles', type: 'json' }], { custom: { betterAuth: { roleField: 'roles' } } }))
      .toContain('`roles`')
  })

  it('says nothing about rules that hold, or that it cannot judge', async () => {
    expect(await warnings(closed)).toBe('')
    expect(await warnings({ ...closed, update: canUpdateOwnFields() })).toBe('')
    expect(await warnings({ ...closed, update: isAdminOrSelf() }, [{ ...role, access: { update: isAdminField() } } as Field])).toBe('')
    expect(await warnings({ ...closed, update: () => true })).toBe('')
  })

  it('leaves collections alone that do not sign in with Better Auth', async () => {
    expect(await warnings(closed, [role], { collections: [{ slug: 'customers', auth: true, fields: [] }] })).toBe('')
  })
})
