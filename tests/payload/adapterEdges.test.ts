import { APIError, ValidationError } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'
import { ORIGIN, PASSWORD, startSite } from './site.js'

let site: Awaited<ReturnType<typeof startSite>>
afterEach(async () => { await site?.payload.destroy() })

it('returns the status of a Payload APIError and only its public message', async () => {
  site = await startSite('serial', {
    usersHooks: { beforeChange: [({ data }) => {
      if (data.name === 'plain') throw new Error('private')
      if (data.name === 'validation') throw new ValidationError({ errors: [{ path: 'name', message: 'private' }] })
      throw new APIError('Sign-ups are closed', 403, undefined, data.name === 'public')
    }] },
  })
  for (const name of ['public', 'private', 'plain', 'validation']) {
    const { status, json } = await site.browser().fetch('/auth/sign-up/email', {
      body: { name, email: name + '@example.test', password: PASSWORD },
    })
    if (name === 'plain' || name === 'validation') {
      expect([status, json?.code]).toEqual([422, 'FAILED_TO_CREATE_USER'])
    } else {
      expect(status).toBe(403)
      expect(json.message === 'Sign-ups are closed').toBe(name === 'public')
    }
  }
})

it('answers 500 when an organization collection is missing', async () => {
  site = await startSite('serial', {
    latePlugins: [config => ({ ...config, collections: config.collections?.filter(c => c.slug !== 'organizations' && !['members', 'invitations'].includes(c.slug)) })],
  })
  const browser = site.browser()
  await browser.signUp('owner')
  const result = await browser.fetch('/auth/organization/create', { body: { name: 'Example', slug: 'example' } })
  expect(result.status).toBe(500)
  expect(JSON.stringify(result.json)).not.toContain('organizations')
})

it('consults request-dependent trusted origins before creating an admin key', async () => {
  const portal = 'https://admin.example.test'
  const trusted = vi.fn(async (request?: Request) => request ? [portal] : [])
  site = await startSite('serial', { trustedOrigins: trusted, disableOriginCheck: false, inferBaseURL: true })
  const browser = site.browser()
  await browser.signUp('admin')
  trusted.mockClear()
  const response = await browser.fetch('/auth/api-key/create', { body: { name: 'reports', callbackURL: portal } })
  expect(response.status).toBe(200)
  expect(trusted).toHaveBeenCalledWith(expect.objectContaining({ url: ORIGIN + '/api/auth/api-key/create' }))
})

it.each([undefined, '/identity'])('returns 404 for disabled key creation at mount %s', async authBasePath => {
  site = await startSite('serial', { authBasePath, disabledPaths: ['/api-key/create'] })
  const client = site.browser()
  const mount = authBasePath ?? '/auth'
  expect((await client.fetch(mount + '/ok')).status).toBe(200)
  expect((await client.fetch(mount + '/api-key/create', { body: { name: 'reports' } })).status).toBe(404)
})

it('uses singular collections for sign-up, organization membership, key scopes and deletion', async () => {
  site = await startSite('serial', { collections: { usePlural: false } })
  const browser = site.browser()
  await browser.signUp('owner')
  const org = await browser.fetch('/auth/organization/create', { body: { name: 'Example', slug: 'example' } })
  expect(org.status).toBe(200)
  await browser.fetch('/auth/organization/set-active', { body: { organizationId: org.json.id } })
  expect((await site.payload.auth({ headers: new Headers({ cookie: browser.cookie }) })).user).toMatchObject({ collection: 'user', organizationRole: 'owner' })
  const key = await browser.fetch('/auth/api-key/create', { body: { name: 'reports', permissions: { notes: ['read'] } } })
  expect(key.status).toBe(200)
  const { user } = await site.payload.auth({ headers: new Headers({ 'x-api-key': key.json.key }) })
  expect(user?.apiKeyScopes).toContain('notes:read')
  expect((await browser.fetch('/auth/delete-user', { body: { password: PASSWORD } })).status).toBe(200)
  for (const collection of ['user', 'session', 'account', 'member', 'apikey']) {
    expect((await site.payload.count({ collection, overrideAccess: true })).totalDocs, collection).toBe(0)
  }
})

it('evaluates field defaults on each Payload create in augmented and generated collections', async () => {
  let sequence = 0
  const stamp = { type: 'string' as const, defaultValue: () => String(++sequence) }
  site = await startSite('serial', {
    additionalFields: { stamp },
    plugins: [{ id: 'stamps', schema: { stamp: { fields: { stamp } } } }],
  })
  for (const collection of ['users', 'stamps']) {
    const create = (n: number) => site.payload.create({ collection, overrideAccess: true, data: { email: n + '@example.test', name: 'Example' } })
    expect.soft((await create(1)).stamp, collection).not.toBe((await create(2)).stamp)
  }
})

it('explains how to keep a users collection with singular generated collections', async () => {
  await expect(startSite('serial', { usersSlug: 'users', collections: { usePlural: false } }))
    .rejects.toThrow(/user\.modelName.*users/)
  site = await startSite('serial', { usersSlug: 'users', userModelName: 'users', collections: { usePlural: false } })
  await site.browser().signUp('owner')
  expect((await site.payload.count({ collection: 'session', overrideAccess: true })).totalDocs).toBe(1)
})

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'builds links to a renamed plugin model (usePlural %s, renamed user %s)', async (usePlural, renameUser) => {
    const slug = (model: string) => usePlural ? model + 's' : model
    site = await startSite('serial', {
      userModelName: renameUser ? 'person' : undefined, usersSlug: slug(renameUser ? 'person' : 'user'), collections: { usePlural },
      plugins: [{ id: 'tickets', schema: {
        club: { modelName: 'chapter', fields: { title: { type: 'string' } } },
        ticket: { fields: { clubId: { type: 'string', references: { model: 'club', field: 'id' } } } },
      } }],
    })
    for (const [model, field, target] of [['session', 'user', renameUser ? 'person' : 'user'], ['ticket', 'club', 'chapter']]) {
      expect(site.payload.collections[slug(model)].config.fields)
        .toContainEqual(expect.objectContaining({ name: field, relationTo: slug(target) }))
    }
    await site.browser().signUp('owner')
  },
)
