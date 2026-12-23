import type { Access, FieldAccess, PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'
import {
  canUpdateOwnFields, hasAdminRoles, hasAllRoles, hasAnyRole, hasRole, hasRoleField, isAdmin, isAdminField, isAdminOrSelf,
  isApiKeyUser, isAuthenticated, isAuthenticatedField, requireAllRoles,
} from '../../src/index.js'
import { isApiKeyRequest, scopesAreUnknown, unknownScopes } from '../../src/utils/apiKeyRequest.js'

const person = { id: 1, role: 'admin' }
const helpers: Record<string, (options?: { allowApiKeys?: boolean }) => Access | FieldAccess> = {
  hasAdminRoles, isAdmin, isAdminField, isAdminOrSelf, canUpdateOwnFields, isAuthenticated, isAuthenticatedField,
  hasRole: (options) => hasRole(['admin'], options),
  hasRoleField: (options) => hasRoleField(['admin'], options),
  requireAllRoles: (options) => requireAllRoles(['admin'], options),
}

describe.each(Object.entries(helpers))('%s', (_name, helper) => {
  const ask = (user: object, options?: { allowApiKeys?: boolean }) =>
    helper(options)({ req: { user } as unknown as PayloadRequest, id: 1, data: { name: 'x' } } as never)

  it.each([[['posts:read']], [[]]])('refuses the API key of an administrator (%j)', async (apiKeyScopes) => {
    expect(await ask({ ...person, apiKeyScopes })).toBe(false)
    expect(await ask({ ...person, role: 'user', apiKeyScopes })).toBe(false)
    expect(await ask({ ...person, apiKeyScopes }, { allowApiKeys: false })).toBe(false)
  })

  it('lets a session through, and a key when told to', async () => {
    expect(await ask(person)).toBe(true)
    expect(await ask({ ...person, apiKeyScopes: ['posts:read'] }, { allowApiKeys: true })).toBe(true)
  })
})

describe('the plain role checks', () => {
  const key = { roles: ['admin'], apiKeyScopes: [] }

  it('find no roles on a user an API key stands in for', () => {
    expect(hasAnyRole(key, ['admin'], 'roles')).toBe(false)
    expect(hasAllRoles(key, ['admin'], 'roles')).toBe(false)
    expect(hasAnyRole(key, ['admin'], { roleField: 'roles', allowApiKeys: true })).toBe(true)
    expect(hasAllRoles({ roles: ['admin'] }, ['admin'], { roleField: 'roles' })).toBe(true)
    expect([isApiKeyUser(key), isApiKeyUser(person), isApiKeyUser(null)]).toEqual([true, false, false])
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
