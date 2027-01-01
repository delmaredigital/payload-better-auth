import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { admin, deviceAuthorization, organization } from 'better-auth/plugins'
import { nextCookies } from 'better-auth/next-js'
import { vi } from 'vitest'
import type { Config, BasePayload, CollectionConfig } from 'payload'
import { createBetterAuthPlugin, payloadBetterAuth, type PayloadBetterAuthOptions } from '../../src/index.js'
import { onPayload4 } from '../setup/major.js'

const pkg = '@delmaredigital/payload-better-auth'
const suffix = onPayload4 ? '/payload-4' : ''
const plain = pkg + '/rsc' + suffix + '#LoginViewWrapper'
const withPasskey = pkg + '/components/login-passkey' + suffix + '#LoginViewWrapperWithPasskey'

async function setup(settings: Partial<PayloadBetterAuthOptions> = {}, site: Partial<Config> = {}, engine = 'postgres', idType = 'number') {
  const auth = vi.fn((options, _payload) => ({ options }))
  const config = await payloadBetterAuth({ options: {}, ...settings, auth: auth as never })({
    db: { name: engine, defaultIDType: idType }, routes: { api: '/api' }, ...site,
  } as Config)
  const payload = { config, db: config.db, collections: {} } as BasePayload
  const init = () => config.onInit!(payload)
  return { config, init, auth, payload }
}

describe('payloadBetterAuth configuration', () => {
  describe.each(['one call', 'separate'])('%s startup with a custom auth mount', setupName => {
    it.each([
      { keys: true, bans: true, register: false },
      { keys: true, bans: false, register: false },
      { keys: false, bans: true, register: false },
      { keys: false, bans: false, register: false },
      { keys: true, bans: true, register: true },
    ])('reports only the route checks in use ($keys, $bans, $register)', async ({ keys, bans, register }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const options = { plugins: [...(keys ? [apiKey()] : []), ...(bans ? [admin()] : [])] }
        const config = setupName === 'one call'
          ? (await setup({ options, autoRegisterEndpoints: register })).config
          : await createBetterAuthPlugin({ autoRegisterEndpoints: register, createAuth: () => ({ options }) })({ collections: [] } as unknown as Config)
        const payload = { config, db: { name: 'postgres', defaultIDType: 'number' }, collections: {} } as unknown as BasePayload
        await config.onInit!(payload)
        await config.onInit!(payload)
        const messages = warn.mock.calls.map(([message]) => String(message)).filter(m => m.includes('autoRegisterEndpoints: false'))
        expect(messages).toHaveLength(!register && (keys || bans) ? 1 : 0)
        if (messages.length) {
          expect(messages[0].includes('API keys')).toBe(keys)
          expect(messages[0].includes('manage them')).toBe(keys)
          expect(messages[0].includes('banned people')).toBe(bans)
        }
      } finally { warn.mockRestore() }
    })
  })

  it.each([
    ['without the plugin', false, {}, plain],
    ['passkey', true, {}, withPasskey],
    ['custom view', true, { loginViewComponent: 'app/login#View' }, 'app/login#View'],
    ['disabled view', true, { disableLoginView: true }, undefined],
    ['disabled passkeys', true, { login: { enablePasskey: false } }, plain],
  ] as const)('selects the login view for %s', async (_case, enabled, admin, expected) => {
    const { config } = await setup({ options: { plugins: enabled ? [passkey()] : [] }, admin })
    expect(config.admin?.components?.views?.login?.Component).toBe(expected)
    if (!enabled) expect(JSON.stringify(config)).not.toContain('login-passkey')
  })

  it.each([true, {}, { disableLocalStrategy: false }] as const)('refuses a local login (%j)', async auth => {
    await expect(setup({}, { collections: [{ slug: 'users', fields: [], auth } as CollectionConfig] }))
      .rejects.toThrow(/users.*Set auth.disableLocalStrategy: true/)
  })

  it('fills undefined operations, preserves rules, field and hook order, and keeps existing strategies', async () => {
    const rule = () => true
    const hook = () => {}
    const strategies = [{ name: 'site', authenticate: vi.fn() }, { name: 'better-auth', authenticate: vi.fn() }]
    const fields: CollectionConfig['fields'] = [{ type: 'text', name: 'last' }, { type: 'text', name: 'first' }]
    const { config } = await setup({}, { collections: [{
      slug: 'users', auth: { disableLocalStrategy: true, strategies }, fields,
      hooks: { afterChange: [hook, hook] }, access: { delete: rule, read: rule, create: undefined },
    }] })
    const [users] = config.collections!
    expect(Object.keys(users.access!).slice(0, 2)).toEqual(['delete', 'read'])
    expect(users.access?.read).toBe(rule)
    for (const operation of ['create', 'read', 'update', 'delete', 'admin'] as const) expect(users.access?.[operation]).toBeTypeOf('function')
    expect(users.auth).toMatchObject({ strategies, disableLocalStrategy: true })
    expect(users.fields.slice(0, 2)).toEqual(fields)
    expect(users.hooks?.afterChange?.slice(0, 2)).toEqual([hook, hook])
  })

  it('keeps the site management field when passkeys are enabled', async () => {
    const field = { name: 'passkeysManagement', type: 'ui', admin: { components: { Field: 'site/Passkeys' } } } as const
    const { config } = await setup({ options: { plugins: [passkey()] } }, { collections: [{ slug: 'users', fields: [field] }] })
    expect(config.collections![0].fields.filter(f => 'name' in f && f.name === field.name)).toEqual([field])
  })

  it('warns once with exactly the operations filled on an existing collection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { config, init } = await setup({ admin: { login: { requiredRole: null } } },
        { collections: [{ slug: 'users', fields: [], access: { read: () => false } }] })
      expect(config.collections![0].access?.admin).toBeUndefined()
      await init()
      await init()
      const filled = warn.mock.calls.filter(([message]) => String(message).includes('Filled missing access'))
      expect(filled).toHaveLength(1)
      expect(filled[0][0]).toContain('"users": create, update, delete.')
    } finally { warn.mockRestore() }
  })

  it('defaults the user administrator to admin and rejects a login list excluding it', async () => {
    await expect(setup({ admin: { login: { requiredRole: ['editor', 'manager'] } } }))
      .rejects.toThrow(/first administrator has role 'admin'.*admin.login.requiredRole.*firstUserAdmin.adminRole/)
  })

  it.each([{}, { login: { requiredRole: null } }, { loginViewComponent: 'site/login' }, { disableLoginView: true }])(
    'refuses a client-writable role regardless of the panel gate (%j)', async admin => {
      for (const input of [undefined, true]) {
        await expect(setup({ admin, roleField: 'rank', options: { user: { additionalFields: {
          role: { type: 'string', fieldName: 'rank', input },
        } } } })).rejects.toThrow(/input: false.*user.additionalFields.role/)
      }
    })

  it('refuses a plugin that makes a protected role writable in Better Auth requests', async () => {
    await expect(setup({ options: {
      user: { additionalFields: { role: { type: 'string', input: false } } },
      plugins: [{ id: 'extra', schema: { user: { fields: { role: { type: 'string' } } } } }],
    } })).rejects.toThrow(/input: false.*role.*extra/)
  })

  it('checks the role input policy on the options returned by the auth factory', async () => {
    const { auth, init } = await setup({ autoRegisterEndpoints: false })
    auth.mockImplementationOnce(options => ({ options, $context: Promise.resolve({ options: {
      ...options, user: { additionalFields: { role: { type: 'string' } } },
    } }) }))
    await expect(init()).rejects.toThrow(/input: false.*user.additionalFields.role/)
  })

  it('awaits an async auth factory before checking its resolved options', async () => {
    const options = { baseURL: 'http://localhost:3000', secret: 'local-test-only-secret-for-async-factory' }
    const config = await payloadBetterAuth({ options, auth: async configured => betterAuth(configured) })({
      db: { name: 'sqlite', defaultIDType: 'text' }, routes: { api: '/api' },
    } as Config)
    const payload = { config, db: config.db } as BasePayload
    await config.onInit!(payload)
    expect(Reflect.get(payload, 'betterAuth').options.basePath).toBe('/api/auth')
  })

  it('restores generated Users rules after customization and accepts stored server-side users', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { config, init } = await setup({ customizeCollection: (key, c) => {
        if (key !== 'user') return c
        c.access = { read: () => true }
        c.versions = true
        return c
      } })
      const rules = config.collections![0].access!
      expect(await rules.read!({ req: { user: null } } as never)).toBe(true)
      expect(await rules.read!({ req: { user: { id: 1, collection: 'customers' } } } as never)).toBe(false)
      expect(await rules.create!({ req: { user: { id: 1, role: 'admin' } } } as never)).toBe(true)
      expect(await rules.create!({ req: { user: { id: 1, role: 'admin', collection: 'customers' } } } as never)).toBe(false)
      await init()
      expect(warn.mock.calls.find(([m]) => String(m).includes('omitted by customizeCollection'))?.[0])
        .toContain('"users": create, update, delete, admin' + (onPayload4 ? '.' : ', readVersions.'))
    } finally { warn.mockRestore() }
  })

  it.each(['passkey', 'twoFactor'])('leaves a site plugin model named %s to Payload', async model => {
    const { config } = await setup({
      options: { plugins: [{ id: 'tickets', schema: { [model]: { modelName: 'ticket', fields: { title: { type: 'string' } } } } }] },
      customizeCollection: (key, c) => key === model ? { ...c, access: { read: () => true } } : c,
    })
    const tickets = config.collections!.find(c => c.slug === 'tickets')!
    expect(tickets.custom?.betterAuthModel).toBeUndefined()
    expect(await tickets.access!.create!({ req: { user: { id: 1, collection: 'users' } } } as never)).toBe(true)
  })

  it('restores omitted operations on renamed first-party plugin tables and preserves explicit rules', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { config, init } = await setup({
        options: { plugins: [deviceAuthorization({ schema: { deviceCode: { modelName: 'deviceGrant' } } })] },
        customizeCollection: (model, collection) => model === 'deviceCode'
          ? { ...collection, access: { update: ({ req }) => Boolean(req.user) } }
          : collection,
      })
      await init()
      expect(warn.mock.calls.find(([m]) => String(m).includes('omitted by customizeCollection'))?.[0])
        .toContain('"deviceGrants": read, create, delete.')
      const access = config.collections!.find(c => c.slug === 'deviceGrants')!.access!
      const signedIn = { req: { user: { id: 1, collection: 'users', role: 'user' } } } as never
      expect(await access.read!(signedIn)).toBe(false)
      expect(await access.update!(signedIn)).toBe(true)
    } finally { warn.mockRestore() }
  })

  it('fills and reports only the missing Payload 3 version rule', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const settings = { admin: { login: { requiredRole: null } } }
      const existing = { slug: 'users', fields: [], versions: { maxPerDoc: 4 } }
      const { config, init } = await setup(settings, { collections: [existing] })
      expect(typeof config.collections![0].access?.readVersions).toBe(onPayload4 ? 'undefined' : 'function')
      await init()
      expect(warn.mock.calls.find(([m]) => String(m).includes('Filled missing access'))?.[0].includes('readVersions')).toBe(!onPayload4)
      const readVersions = () => false
      const site = await setup(settings, { collections: [{ ...existing, access: { readVersions } }] })
      expect(site.config.collections![0].access?.readVersions).toBe(readVersions)
    } finally { warn.mockRestore() }
  })

  it('uses only the resolved admin roles and honors requireAllRoles', async () => {
    const { config } = await setup({ firstUserAdmin: { adminRole: 'super-admin' } })
    const admin = config.collections![0].access!.admin!
    const as = (role: string | string[]) => ({ req: { user: { id: 1, role, collection: 'users' }, payload: { config } } } as never)
    expect(await admin(as('admin'))).toBe(false)
    const all = await setup({ options: { user: { additionalFields: { role: { type: 'string[]', input: false } } } },
      firstUserAdmin: false, acknowledgeRoleGuardDisabled: true,
      admin: { login: { requiredRole: ['editor', 'verified'], requireAllRoles: true } } })
    await all.init()
    const access = all.config.collections![0].access!
    expect(await access.create!(as('editor'))).toBe(false)
    expect(await access.admin!(as('editor'))).toBe(false)
    expect(await access.admin!(as(['editor', 'verified']))).toBe(true)
    expect(await access.create!(as(['editor', 'verified']))).toBe(false)
    expect(await access.create!(as('admin'))).toBe(true)
  })

  it('names the missing session field when an existing collection would lock out the first admin', async () => {
    const { init } = await setup({}, { collections: [{ slug: 'users', fields: [] }] })
    await expect(init()).rejects.toThrow(/options.user.additionalFields/)
  })

  it('refuses a hidden session role and a scalar field asked to hold multiple roles', async () => {
    const hidden = await setup({ options: { user: { additionalFields: { role: { type: 'string', input: false, returned: false } } } } })
    await expect(hidden.init()).rejects.toThrow(/returned: true/)
    const scalar = await setup({ firstUserAdmin: false, acknowledgeRoleGuardDisabled: true,
      admin: { login: { requiredRole: ['editor', 'verified'], requireAllRoles: true } } })
    await expect(scalar.init()).rejects.toThrow(/string\[\]/)
  })

  it('names conflicting first-user and login role settings', async () => {
    await expect(setup({ firstUserAdmin: { adminRole: 'owner' }, admin: { login: { requiredRole: 'editor' } } }))
      .rejects.toThrow(/admin.login.requiredRole.*firstUserAdmin.adminRole/)
  })

  it('appends our strategy after the site strategy', async () => {
    const first = { name: 'site', authenticate: vi.fn() }
    const { config } = await setup({}, { collections: [{
      slug: 'users', fields: [], auth: { disableLocalStrategy: true, strategies: [first] },
    }] })
    expect(config.collections![0].auth).toMatchObject({ strategies: [first, { name: 'better-auth' }] })
  })

  it('uses the model and role names and calls collection customizations', async () => {
    const customizeCollection = vi.fn((_key, c) => ({ ...c, admin: { ...c.admin, hidden: true } }))
    const { config } = await setup({
      options: { user: { modelName: 'person' } }, usePlural: false, roleField: 'rank', customizeCollection,
      skipCollections: ['verification'], adminGroup: 'Security',
    })
    expect(config.admin?.user).toBe('person')
    const [users] = config.collections!
    expect(users).toMatchObject({ slug: 'person', auth: { disableLocalStrategy: true }, versions: false, authorship: false, admin: { hidden: true } })
    expect(users.fields).toContainEqual(expect.objectContaining({ name: 'rank' }))
    expect(config.collections!.find(c => c.slug === 'session')).toMatchObject({ admin: { group: 'Security' } })
    expect(config.collections!.map(c => c.slug)).not.toContain('verification')
    expect(customizeCollection.mock.calls.map(([k]) => k).sort()).toEqual(['account', 'session', 'user'])
  })

  it('leaves a different admin.user and warns once; keeps the nextCookies warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { config, init } = await setup({ options: { plugins: [nextCookies()] } }, { admin: { user: 'staff' } })
      await init()
      await init()
      expect(config.admin?.user).toBe('staff')
      expect(warn.mock.calls.filter(([msg]) => String(msg).includes('set admin.user to "users"'))).toHaveLength(1)
      expect(warn.mock.calls.filter(([msg]) => String(msg).includes('nextCookies()'))).toHaveLength(1)
    } finally { warn.mockRestore() }
  })

  it.each([
    ['postgres', 'number', 'serial'], ['postgres', 'text', 'uuid'],
    ['sqlite', 'number', 'serial'], ['sqlite', 'text', 'uuid'], ['mongoose', 'text', undefined],
  ])('derives generateId for %s with %s IDs', async (engine, idType, expected) => {
    const { init, auth, payload } = await setup({}, {}, engine, idType)
    await init()
    const [options, site] = auth.mock.calls[0]
    expect(options.advanced.database.generateId).toBe(expected)
    expect(typeof options.database).toBe('function')
    expect(site).toBe(payload)
  })

  it.each([
    ['postgres', 'number', 'uuid', /set advanced.database.generateId to 'serial'/],
    ['sqlite', 'text', 'serial', /set advanced.database.generateId to 'uuid'/],
    ['mongoose', 'text', 'uuid', /remove advanced.database.generateId/],
  ] as const)('refuses conflicting %s %s ID generation', async (engine, idType, generateId, message) => {
    const { init, auth } = await setup({ options: { advanced: { database: { generateId } } } }, {}, engine, idType)
    await expect(init()).rejects.toThrow(message)
    expect(auth).not.toHaveBeenCalled()
  })

  it('keeps panel roles out of the generated fallback select', async () => {
    const { config } = await setup({ firstUserAdmin: { adminRole: 'owner', defaultRole: 'reader' },
      admin: { login: { requiredRole: ['owner', 'editor'] } } })
    expect(config.collections![0].fields).toContainEqual(expect.objectContaining({
      name: 'role', type: 'select', defaultValue: 'reader',
      options: [{ label: 'Reader', value: 'reader' }, { label: 'Owner', value: 'owner' }],
    }))
  })

  it('preserves a declared default role in generated users', async () => {
    const { config } = await setup({ options: {
      user: { additionalFields: { role: { type: 'string', defaultValue: 'reader', input: false } } },
    } })
    expect(config.collections![0].fields).toContainEqual(expect.objectContaining({ name: 'role', type: 'text', defaultValue: 'reader' }))
  })

  it('refuses a database plugin supplied only inside the auth factory', async () => {
    const config = await payloadBetterAuth({
      options: { secret: 'local-secret-for-testing-the-auth-factory', baseURL: 'http://localhost:3000' },
      auth: options => betterAuth({ ...options, plugins: [organization()] }),
    })({ db: { name: 'sqlite', defaultIDType: 'text' }, routes: { api: '/api' } } as Config)
    await expect(config.onInit!({ config, db: config.db } as BasePayload))
      .rejects.toThrow(/Declare its plugins in options.plugins/)
  })

  it('keeps a custom UUID generator for a text database', async () => {
    const generateId = () => crypto.randomUUID()
    const { init, auth } = await setup({ options: { advanced: { database: { generateId } } } }, {}, 'sqlite', 'text')
    await init()
    expect(auth.mock.calls[0][0].advanced.database.generateId).toBe(generateId)
  })

  it('preserves a role-free existing users schema when the site manages access', async () => {
    const { config } = await setup({ firstUserAdmin: false, acknowledgeRoleGuardDisabled: true },
      { collections: [{ slug: 'users', fields: [], access: { admin: () => false } }] })
    expect(config.collections![0].fields).not.toContainEqual(expect.objectContaining({ name: 'role' }))
  })

  it('uses a role fieldName supplied by Better Auth and refuses a conflicting roleField', async () => {
    const options = { user: { additionalFields: { role: { type: 'string', fieldName: 'rank', input: false } } } } as const
    const { config } = await setup({ options })
    expect(config.custom?.betterAuth.roleField).toBe('rank')
    expect(config.collections![0].fields).toContainEqual(expect.objectContaining({ name: 'rank' }))
    await expect(setup({ options, roleField: 'role' })).rejects.toThrow(/Set roleField to that stored name/)
    await expect(setup({ options, roleField: 'role' }, { collections: [{ slug: 'users', fields: [] }] }))
      .rejects.toThrow(/Set roleField to that stored name/)
  })

  it('honors a path in baseURL, catches conflicts and strips a trailing slash from the mount', async () => {
    const options = { baseURL: 'https://example.test/api/accounts/' }
    const { config, auth, init } = await setup({ options })
    await init()
    expect(config.endpoints).toContainEqual(expect.objectContaining({ path: '/accounts/:path*' }))
    expect(auth.mock.calls[0][0].basePath).toBe('/api/accounts')
    await expect((await setup({ options, authBasePath: '/auth' })).init()).rejects.toThrow(/Use an origin without a path/)
    expect((await setup({ authBasePath: '/login/' })).config.endpoints?.[0].path).toBe('/login/:path*')
    expect((await setup({ options: { basePath: '/api' } })).config.endpoints?.[0].path).toBe('/:path*')
    await expect(setup({ authBasePath: 'login' })).rejects.toThrow(/Set authBasePath/)
    await expect((await setup({}, { routes: { api: '/v1/' } })).init()).rejects.toThrow("Set routes.api to '/v1'")
  })

  it.each(['/', ''])('refuses an API root Payload cannot route (%j)', async api => {
    await expect((await setup({}, { routes: { api } })).init()).rejects.toThrow("Set routes.api to a non-root path such as '/api'")
  })

  it('keeps compatible explicit settings and mounts a supplied basePath under routes.api', async () => {
    const options: BetterAuthOptions = { basePath: '/v1/login', advanced: { cookiePrefix: 'site', database: { generateId: false } }, database: vi.fn() }
    const { config, init, auth } = await setup({ options }, { routes: { api: '/v1' } }, 'sqlite', 'text')
    await init()
    expect(config.endpoints).toContainEqual(expect.objectContaining({ path: '/login/:path*' }))
    expect(auth.mock.calls[0][0]).toMatchObject(options)
  })

  it('derives basePath from the final routes.api and mount, refuses a conflict, and permits external routing', async () => {
    const { init, auth } = await setup({ authBasePath: '/login' }, { routes: { api: '/v2' } })
    await init()
    expect(auth.mock.calls[0][0].basePath).toBe('/v2/login')
    const options = { basePath: '/external' }
    await expect((await setup({ options, authBasePath: '/login' })).init()).rejects.toThrow("Set options.basePath to '/api/login'")
    const external = await setup({ options, autoRegisterEndpoints: false })
    await external.init()
    expect(external.config.endpoints).toHaveLength(0)
    expect(external.auth.mock.calls[0][0].basePath).toBe('/external')
  })
})

describe('explicit import-map paths on this Payload major', () => {
  it.each(['components', 'components/auth', 'components/twoFactor', 'components/login-passkey', 'rsc', 'rsc/passkey', 'rsc/api-key',
    'components/api-key', 'rsc/passkey/payload-4', 'components/management', '../my-component'])('resolves %s for both setup functions', async entry => {
    const path = (entry.startsWith('.') ? '' : pkg + '/') + entry
    const paired = !entry.startsWith('.') && !['components/api-key', 'rsc/passkey/payload-4', 'components/management'].includes(entry)
    const expected = path + (paired ? suffix : '') + '#View'
    const admin = { loginViewComponent: path + '#View', logoutButtonComponent: path + '#View' }
    const { config } = await setup({ admin })
    expect(config.admin?.components?.views?.login?.Component).toBe(expected)
    expect(config.admin?.components?.logout?.Button).toBe(expected)
    const separate = await createBetterAuthPlugin({ createAuth: vi.fn(), admin: { beforeLoginComponent: path + '#View', disableLoginView: true } })(config)
    expect(separate.admin?.components?.beforeLogin).toContain(expected)
  })
})
