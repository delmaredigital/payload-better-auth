import { vi } from 'vitest'
import { betterAuth } from 'better-auth'
import { payloadBetterAuth, requirePermission } from '../../src/index.js'
import { onPayload4 } from '../setup/major.js'
import { PASSWORD, startSite } from './site.js'

describe('one-call setup', () => {
  it('exports a Payload plugin', () => {
    expect(typeof payloadBetterAuth({ options: {}, auth: options => betterAuth(options) })).toBe('function')
  })

  it('signs in under a renamed singular users collection and resolves singular key and membership slugs', async () => {
    const site = await startSite('uuid', { oneCall: 'generated', userModelName: 'person', usersSlug: 'person', collections: { usePlural: false, roleField: 'rank' } })
    try {
      const browser = site.browser()
      await browser.signUp('renamed')
      expect((await browser.fetch('/auth/get-session')).json.user.rank).toBe('admin')
      expect((await browser.fetch('/person/me')).json.user).toMatchObject({ rank: 'admin', collection: 'person' })
      const { json: { key } } = await browser.fetch('/auth/api-key/create', { body: { name: 'reader', permissions: { notes: ['read'] } } })
      expect((await site.browser().fetch('/notes', { headers: { 'x-api-key': key } })).status).toBe(200)
      const { json: org } = await browser.fetch('/auth/organization/create', { body: { name: 'Club', slug: 'club' } })
      expect((await browser.fetch('/auth/organization/set-active', { body: { organizationId: org.id } })).status).toBe(200)
      expect((await site.payload.auth({ headers: new Headers({ cookie: browser.cookie }) })).user).toMatchObject({ organizationRole: 'owner' })
    } finally {
      await site.payload.destroy()
    }
  })

  it.each(['generated', 'existing'] as const)('lets the first super-admin read all %s users and enter the admin', async oneCall => {
    const site = await startSite('serial', { oneCall, collections: { firstUserAdmin: { adminRole: 'super-admin' } } })
    try {
      const first = site.browser()
      await first.signUp('first')
      const member = site.browser()
      await member.signUp('second')
      expect((await first.fetch('/auth/get-session')).json.user.role).toBe('super-admin')
      expect((await first.fetch('/users')).json.totalDocs).toBe(2)
      expect((await first.fetch('/access')).json.canAccessAdmin).toBe(true)
      const memberAccess = await member.fetch('/access')
      expect(memberAccess.status).toBe(200)
      expect(Boolean(memberAccess.json.canAccessAdmin)).toBe(false)
      expect(site.payload.config.custom.betterAuth.login.requiredRole).toBe('super-admin')
    } finally {
      await site.payload.destroy()
    }
  })

  it.each(['existing', 'generated'] as const)('isolates %s users and generated auth collections from another signed-in collection', async oneCall => {
    const site = await startSite('serial', {
      oneCall, usersSlug: 'staff', userModelName: 'staff',
      collections: {
        usePlural: false,
        ...(oneCall === 'existing' && { access: { read: () => true } }),
        customizeCollection: (model, collection) => model === 'session'
          ? { ...collection, versions: true, access: { read: () => true } } : collection,
      },
      latePlugins: [config => ({ ...config, collections: [...config.collections!, {
        slug: 'customers', auth: true,
        access: { read: ({ req }) => req.user?.collection === 'customers' && { id: { equals: req.user.id } } },
        fields: [{ name: 'role', type: 'text' }],
      }] })],
    })
    try {
      const staff = site.browser()
      const first = await staff.signUp('first')
      const email = 'customer@example.test'
      const customer = await site.payload.create({ collection: 'customers', overrideAccess: true, data: { email, password: PASSWORD, role: 'admin' } })
      expect(String(customer.id)).toBe(String(first.id))
      const signedIn = site.browser()
      expect((await signedIn.fetch('/customers/login', { body: { email, password: PASSWORD } })).status).toBe(200)
      const me = await signedIn.fetch('/customers/me?depth=0')
      expect(me.status, JSON.stringify(me.json.errors)).toBe(200)
      expect(me.json.user?.collection).toBe('customers')
      expect((await signedIn.fetch('/staff')).status).toBe(403)
      expect((await signedIn.fetch(`/staff/${first.id}`, { method: 'PATCH', body: { name: 'Update' } })).status).toBe(403)
      for (const slug of ['session', 'session/versions', 'account', 'apikey']) {
        expect((await signedIn.fetch(`/${slug}`)).status).toBe(403)
        expect((await staff.fetch(`/${slug}`)).status).toBe(200)
      }
    } finally {
      await site.payload.destroy()
    }
  })

  it.each(['generated', 'existing'] as const)('admits an editor to the panel while reserving management of %s users for the administrator', async oneCall => {
    const site = await startSite('serial', { oneCall, additionalFields: { role: { type: 'string', input: false } }, adminOptions: { login: { requiredRole: ['admin', 'editor'] } } })
    try {
      const admin = site.browser()
      const first = await admin.signUp('first')
      const editor = site.browser()
      const second = await editor.signUp('second')
      const edit = (id: string, body: object) => admin.fetch(`/users/${id}`, { method: 'PATCH', body })
      expect((await edit(second.id, { role: 'editor' })).status).toBe(200)
      const permissions = (await editor.fetch('/access')).json
      expect(permissions.canAccessAdmin).toBe(true)
      expect(Boolean(permissions.collections.users.create)).toBe(false)
      expect((await editor.fetch('/users')).json.docs.map((u: { id: number }) => String(u.id))).toEqual([String(second.id)])
      const data = { email: 'third@example.test', name: 'Third', emailVerified: true }
      expect((await editor.fetch('/users', { body: data })).status).toBe(403)
      expect((await editor.fetch(`/users/${first.id}`, { method: 'PATCH', body: { name: 'Changed' } })).status).toBe(403)
      expect((await editor.fetch(`/users/${first.id}`, { method: 'DELETE' })).status).toBe(403)
      expect((await editor.fetch(`/users/${second.id}`, { method: 'PATCH', body: { role: 'admin' } })).status).toBe(403)
      expect((await editor.fetch('/auth/update-user', { body: { role: 'admin' } })).status).toBe(400)
      expect((await editor.fetch('/users/me')).json.user.role).toBe('editor')
      expect((await admin.fetch('/users')).json.totalDocs).toBe(2)
      const created = await admin.fetch('/users', { body: data })
      expect(created.status).toBe(201)
      expect((await edit(created.json.doc.id, { role: 'admin' })).status).toBe(200)
      expect((await admin.fetch(`/users/${created.json.doc.id}`, { method: 'DELETE' })).status).toBe(200)
    } finally { await site.payload.destroy() }
  })

  it.each([false, true])('enforces API-key roles for issuing and using keys with an explicit override = %s', async explicit => {
    const roles = ['admin', 'security']
    const site = await startSite('serial', {
      oneCall: 'generated',
      latePlugins: [config => ({ ...config, collections: config.collections!.map(c => c.slug === 'articles'
        ? { ...c, access: { ...c.access, read: requirePermission('articles', 'read') } } : c) })],
      adminOptions: {
        login: { requiredRole: roles, requireAllRoles: true },
        ...(explicit && { apiKey: { requiredRole: roles } }),
      },
      collections: { firstUserAdmin: false, acknowledgeRoleGuardDisabled: true },
      additionalFields: { role: { type: 'string[]', input: false } },
    })
    try {
      const manager = site.browser()
      const person = await manager.signUp('manager')
      const setRoles = (role: string[]) => site.payload.update({
        collection: 'users', id: person.id, data: { role }, overrideAccess: true,
      })
      await setRoles(roles)
      const created = await manager.fetch('/auth/api-key/create', { body: { name: 'reader', permissions: { articles: ['read'] } } })
      expect(created.status).toBe(200)
      const headers = { 'x-api-key': created.json.key }
      expect((await site.browser().fetch('/articles', { headers })).status).toBe(200)
      for (const role of roles) {
        await setRoles([role])
        expect((await manager.fetch('/auth/api-key/list')).status).toBe(explicit ? 200 : 403)
        expect((await site.browser().fetch('/articles', { headers })).status).toBe(explicit ? 200 : 403)
      }
    } finally { await site.payload.destroy() }
  })

  it.each([undefined, 'generated'] as const)('restores missing built-in operations and leaves custom models to Payload (oneCall=%s)', async oneCall => {
    const warn = vi.spyOn(console, 'warn')
    const site = await startSite('serial', {
      oneCall,
      plugins: [{ id: 'cards', schema: { card: { fields: { title: { type: 'string' } } } } }],
      collections: { customizeCollection: (model, c) => ['member', 'card'].includes(model)
        ? { ...c, versions: true, access: { read: () => true, update: undefined } } : c },
    })
    try {
      const admin = site.browser()
      await admin.signUp('first')
      const member = site.browser()
      await member.signUp('second')
      const { status } = await admin.fetch('/auth/organization/create', { body: { name: 'Club', slug: 'club' } })
      expect(status).toBe(200)
      const membership = (await member.fetch('/members')).json.docs[0]
      for (const actor of [member, admin]) {
        expect((await actor.fetch(`/members/${membership.id}`, { method: 'PATCH', body: { role: 'member' } })).status).toBe(403)
      }
      expect((await member.fetch('/members/versions')).status).toBe(onPayload4 ? 200 : 403)
      expect((await admin.fetch('/members/versions')).status).toBe(200)
      const card = await member.fetch('/cards', { body: { title: 'First' } })
      expect(card.status).toBe(201)
      expect((await member.fetch(`/cards/${card.json.doc.id}`, { method: 'PATCH', body: { title: 'Next' } })).status).toBe(200)
      expect((await member.fetch('/cards/versions')).status).toBe(200)
      const messages = warn.mock.calls.map(([msg]) => String(msg)).filter(msg => msg.includes('omitted by customizeCollection'))
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('"members": create, update, delete' + (onPayload4 ? '.' : ', readVersions.'))
      expect(messages[0]).not.toContain('cards')
    } finally {
      warn.mockRestore()
      await site.payload.destroy()
    }
  })

  it('restricts version history on a versioned site users collection', async () => {
    const site = await startSite('serial', { oneCall: 'existing', usersVersions: true,
      collections: { firstUserAdmin: { adminRole: 'chief' } } })
    try {
      const admin = site.browser()
      const first = await admin.signUp('first')
      const member = site.browser()
      const second = await member.signUp('second')
      const list = await admin.fetch('/users/versions?depth=0')
      expect(list.status).toBe(200)
      expect(list.json.docs.map((v: { parent: number }) => v.parent)).toEqual(expect.arrayContaining([Number(first.id), Number(second.id)]))
      const own = await member.fetch('/users/versions?depth=0')
      if (onPayload4) {
        expect(own.status).toBe(200)
        expect(own.json.docs.length).toBeGreaterThan(0)
        expect(own.json.docs.every((v: { parent: number }) => v.parent === Number(second.id))).toBe(true)
      } else {
        expect(own.status).toBe(403)
      }
      const version = list.json.docs.find((v: { parent: number }) => v.parent === Number(first.id))
      expect((await admin.fetch(`/users/versions/${version.id}`)).status).toBe(200)
      expect([403, 404]).toContain((await member.fetch(`/users/versions/${version.id}`)).status)
    } finally {
      await site.payload.destroy()
    }
  })

  describe.each(['serial', 'uuid'] as const)('%s ids', idType => {
    it.each(['generated', 'existing'] as const)('serves sessions, permissions and organizations with %s users', async users => {
      const site = await startSite(idType, { oneCall: users })
      try {
        const admin = site.browser()
        const member = site.browser()
        const first = await admin.signUp('first')
        const second = await member.signUp('second')
        expect((await admin.fetch('/users/me')).json.user.role).toBe('admin')
        expect((await member.fetch('/users/me')).json.user.role).toBe('user')
        expect((await member.fetch(`/users/${second.id}`, { method: 'PATCH', body: { role: 'admin' } })).status).toBe(403)
        expect((await member.fetch('/users/me')).json.user.role).toBe('user')
        const returning = site.browser()
        expect((await returning.fetch('/auth/sign-in/email', { body: { email: first.email, password: PASSWORD } })).status).toBe(200)
        const { json: { key } } = await returning.fetch('/auth/api-key/create', { body: { name: 'reader', permissions: { notes: ['read'] } } })
        const headers = { 'x-api-key': key }
        expect((await site.browser().fetch('/notes', { headers })).status).toBe(200)
        expect((await site.browser().fetch('/notes', { headers, body: { title: 'denied' } })).status).toBe(403)
        const { json: org } = await member.fetch('/auth/organization/create', { body: { name: 'Club', slug: 'club' } })
        expect((await member.fetch('/auth/organization/set-active', { body: { organizationId: org.id } })).status).toBe(200)
        const me = (await site.payload.auth({ headers: new Headers({ cookie: member.cookie }) })).user as Record<string, unknown>
        expect(me.organizationRole).toBe('owner')
        const { json: { doc: note } } = await member.fetch('/notes', { body: { title: 'draft' } })
        expect((await member.fetch(`/notes/${note.id}`, { method: 'PATCH', body: { title: 'edited' } })).status).toBe(200)
        expect(me.activeOrganizationId).toEqual(idType === 'serial' ? Number(org.id) : org.id)
      } finally {
        await site.payload.destroy()
      }
    }, 120_000)
  })
})
