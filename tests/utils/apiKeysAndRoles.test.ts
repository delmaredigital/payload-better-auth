import type { Access, FieldAccess, PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'
import {
  canUpdateOwnFields, hasAdminRoles, hasAllRoles, hasAnyRole, hasRole, hasRoleField, isAdmin, isAdminField, isAdminOrSelf,
  isAuthenticated, isAuthenticatedField, isSessionUser, requireAllRoles,
} from '../../src/index.js'
import { isApiKeyRequest, scopesAreUnknown, unknownScopes } from '../../src/utils/apiKeyRequest.js'

const person = { id: 1, role: 'admin' }
const helpers: Record<string, (options?: { allowTokens?: boolean | string }) => Access | FieldAccess> = {
  hasAdminRoles, isAdmin, isAdminField, isAdminOrSelf, canUpdateOwnFields, isAuthenticated, isAuthenticatedField,
  hasRole: (options) => hasRole(['admin'], options),
  hasRoleField: (options) => hasRoleField(['admin'], options),
  requireAllRoles: (options) => requireAllRoles(['admin'], options),
}

describe.each(Object.entries(helpers))('%s', (_name, helper) => {
  const ask = (user: object, options?: { allowTokens?: boolean | string }) =>
    helper(options)({ req: { user } as unknown as PayloadRequest, id: 1, data: { name: 'x' } } as never)

  const kinds = ['apiKeyScopes', 'oauthScopes']

  it.each(kinds)('refuses an administrator who only sent %s', async (kind) => {
    for (const scopes of [['posts:read'], []]) {
      expect(await ask({ ...person, [kind]: scopes })).toBe(false)
      expect(await ask({ ...person, role: 'user', [kind]: scopes })).toBe(false)
      expect(await ask({ ...person, [kind]: scopes }, { allowTokens: false })).toBe(false)
    }
  })

  it.each(kinds)('lets a session through, and %s when told to', async (kind) => {
    expect(await ask(person)).toBe(true)
    const user = { ...person, [kind]: ['posts:create', 'pages:read'] }
    expect(await ask(user, { allowTokens: true })).toBe(true)
    expect(await ask(user, { allowTokens: 'posts:write' })).toBe(true)
    for (const other of ['pages:write', 'posts:read', 'posts', ':', '']) expect(await ask(user, { allowTokens: other })).toBe(false)
  })
})

describe('collection-scoped access helpers', () => {
  const helpers = [isAdmin, isAdminField, hasAdminRoles, isAdminOrSelf, canUpdateOwnFields]
  for (const helper of helpers) {
    it(`${helper.name} checks the collection before accepting a role or an ID`, async () => {
      const ask = (collection?: string, role = 'admin', userSlug?: string) =>
        helper({ userSlug })({ req: { user: { id: 1, role, collection } }, id: 1, data: { name: 'Member' } } as never)
      expect(await ask('staff', 'admin', 'staff')).toBe(true)
      expect(await ask(undefined, 'admin', 'staff')).toBe(false)
      expect(await ask('customers', 'admin', 'staff')).toBe(false)
      expect(await ask('customers', 'user', 'staff')).toBe(false)
      expect(await ask('customers')).toBe(true)
    })
  }
})

describe('the plain role checks', () => {
  const key = { roles: ['admin'], apiKeyScopes: [] }

  it('find no roles on a user an API key stands in for', () => {
    expect(hasAnyRole(key, ['admin'], 'roles')).toBe(false)
    expect(hasAllRoles(key, ['admin'], 'roles')).toBe(false)
    expect(hasAnyRole(key, ['admin'], { roleField: 'roles', allowTokens: true })).toBe(true)
    expect(hasAllRoles({ roles: ['admin'] }, ['admin'], { roleField: 'roles' })).toBe(true)
    expect([isSessionUser(key), isSessionUser({ oauthScopes: [] }), isSessionUser(person), isSessionUser(null)]).toEqual([false, false, true, false])
  })

  it('requires the configured collection for named role helpers, including opted-in tokens', async () => {
    const options = { roleField: 'roles', userSlug: 'staff', allowTokens: true }
    for (const collection of ['customers', 'staff']) {
      const user = { ...key, collection }
      const expected = collection === 'staff'
      expect(hasAnyRole(user, ['admin'], options)).toBe(expected)
      expect(hasAllRoles(user, ['admin'], options)).toBe(expected)
      for (const helper of [hasRole, hasRoleField, requireAllRoles]) {
        expect(await helper(['admin'], options)({ req: { user } } as never)).toBe(expected)
      }
    }
  })

  it('keep taking the role field as a string', async () => {
    const req = { user: { roles: ['admin'] } } as unknown as PayloadRequest
    expect(await hasRole(['admin'], 'roles')({ req })).toBe(true)
    expect(await requireAllRoles(['admin'], 'roles')({ req })).toBe(true)
  })
})

describe('recognizing an API key request', () => {
  const headers = new Headers()
  const auth = (matcher: (context: { headers: Headers }) => unknown) =>
    ({ options: { plugins: [{ id: 'other' }, { id: 'api-key', hooks: { before: [{ matcher }] } }] } })

  it('asks the plugin, and fails closed when it throws', async () => {
    expect(await isApiKeyRequest(auth((context) => context.headers === headers), { headers, path: '/x' })).toBe(true)
    expect(await isApiKeyRequest(auth(() => false), { headers, path: '/x' })).toBe(false)
    expect(await isApiKeyRequest(auth(() => { throw new Error('no') }), { headers, path: '/x' })).toBe(true)
    expect(await isApiKeyRequest({ options: { plugins: [] } }, { headers, path: '/x' })).toBeUndefined()
  })

  it('finds a plugin that another plugin added', async () => {
    const { options } = auth(() => true)
    expect(await isApiKeyRequest({ $context: Promise.resolve({ options }), options: {} }, { headers, path: '/x' })).toBe(true)
  })

  it('tells unknown permissions from none', () => {
    expect(unknownScopes()).toEqual([])
    expect([scopesAreUnknown(unknownScopes()), scopesAreUnknown([]), scopesAreUnknown(undefined)]).toEqual([true, false, false])
  })
})
