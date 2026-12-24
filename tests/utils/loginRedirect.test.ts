import { describe, expect, it } from 'vitest'
import { adminRedirect } from '../../src/utils/loginRedirect.js'

const ORIGIN = 'https://site.example'
const to = (value: string | null | undefined, admin = '/admin') => adminRedirect(value, { admin }, ORIGIN)

describe('adminRedirect', () => {
  it.each([
    '/admin', '/admin/', '/admin/collections/users', '/admin/collections/posts?limit=10&page=2#row-3',
    '/admin/collections/posts?where[title][equals]=a//b', '/admin/logins',
    // Stays a path of the admin panel, whatever it decodes to
    '/admin/%2F%2Fevil.example',
  ])('goes back to %s', (path) => {
    expect(to(path)).toBe(path)
  })

  it.each([
    // Another site
    '//evil.example', '///evil.example', '//evil.example/admin', '/\\evil.example', '\\\\evil.example', '/\\/evil.example',
    'https://evil.example/admin', 'https:evil.example', 'https:/evil.example', 'HTTPS://evil.example/admin', '//user@evil.example/admin',
    'javascript:alert(1)', 'data:text/html,x', 'evil.example/admin', 'admin/collections',
    // The same, hidden from a check that does not read it as a browser does
    '/\t/evil.example', '/\n/evil.example', '\t//evil.example', ' //evil.example', '/admin\\..\\..\\\\evil.example',
    '/admin/..//evil.example', '/admin/%2e%2e//evil.example', '/admin/../%5Cevil.example', '/admin//evil.example',
    // Decoded once by the browser already, so these arrive with their escapes
    '%2F%2Fevil.example', '/%2Fevil.example', '/%5Cevil.example', '/%09/evil.example',
    // This site, but not its admin panel
    '/', '/api/users', '/administrator', '/admin-old/users', '/admin.html', '/Admin/collections', '/admin/../api/users', '/admin%2F..%2Fapi',
    // Would go round in circles, or sign out again
    '/admin/login', '/admin/login?redirect=/admin', '/admin/logout', '/admin/logout/now', '/admin/x/../logout',
    '', null, undefined,
  ])('refuses %j', (value) => {
    expect(to(value)).toBeNull()
  })

  it('works for an admin panel at the root of the site', () => {
    expect(to('/collections/users', '/')).toBe('/collections/users')
    expect(to('/', '/')).toBe('/')
    for (const value of ['//evil.example', '/x/..//evil.example', '/%2e%2e//evil.example', '/login']) expect(to(value, '/')).toBeNull()
  })

  it("knows the site's own names for the login and logout pages", () => {
    const routes = { admin: '/cms', login: '/enter', logout: '/leave' }
    expect(adminRedirect('/cms/enter', routes, ORIGIN)).toBeNull()
    expect(adminRedirect('/cms/leave', routes, ORIGIN)).toBeNull()
    expect(adminRedirect('/cms/login', routes, ORIGIN)).toBe('/cms/login')
  })
})
