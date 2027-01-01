import { admin } from 'better-auth/plugins'
import { defaultRoles, userAc } from 'better-auth/plugins/admin/access'
import { startSite } from './site.js'

it('stores an editor assigned by the Better Auth admin plugin', async () => {
  const site = await startSite('serial', {
    oneCall: 'generated', plugins: [admin({ roles: { ...defaultRoles, editor: userAc } })],
  })
  try {
    const first = site.browser()
    await first.signUp('first')
    const member = site.browser()
    const user = await member.signUp('member')
    expect((await first.fetch('/auth/admin/set-role', { body: { userId: String(user.id), role: 'editor' } })).status).toBe(200)
    expect((await member.fetch('/auth/get-session')).json.user.role).toBe('editor')
  } finally { await site.payload.destroy() }
})

it('stores the default role chosen by the site admin plugin', async () => {
  const site = await startSite('serial', {
    oneCall: 'generated', plugins: [admin({ defaultRole: 'reader', roles: { ...defaultRoles, reader: userAc } })],
    collections: { firstUserAdmin: false, acknowledgeRoleGuardDisabled: true },
  })
  try {
    const member = site.browser()
    await member.signUp('reader')
    expect((await member.fetch('/auth/get-session')).json.user.role).toBe('reader')
  } finally { await site.payload.destroy() }
})

it.each(['generated', 'existing', undefined] as const)('uses the administrator role for auth tables and key management (oneCall=%s)', async oneCall => {
  const site = await startSite('serial', {
    oneCall,
    collections: { firstUserAdmin: { adminRole: 'owner' } },
    usersFields: [{ name: 'role', type: 'text' }],
  })
  try {
    const first = site.browser()
    await first.signUp('first')
    for (const path of ['/sessions', '/auth/api-key/list']) {
      expect((await first.fetch(path)).status, path).toBe(oneCall ? 200 : 403)
    }
  } finally { await site.payload.destroy() }
})

describe.each(['generated', undefined] as const)('role storage (oneCall=%s)', oneCall => {
  it.each(['string[]', 'json'] as const)('writes first and subsequent roles as lists for %s', async type => {
    const site = await startSite('serial', {
      oneCall,
      additionalFields: { role: { type, input: false } },
      usersFields: [{ name: 'role', type: 'json' }],
    })
    try {
      for (const [name, role] of [['first', 'admin'], ['second', 'user']]) {
        const browser = site.browser()
        await browser.signUp(name)
        expect((await browser.fetch('/auth/get-session')).json.user.role).toEqual([role])
      }
    } finally { await site.payload.destroy() }
  })
})
