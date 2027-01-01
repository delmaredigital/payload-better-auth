/**
 * A whole site, as the README sets one up: real Payload, real Better Auth, and
 * every request through Payload's own REST handler. SQLite in memory, or Postgres
 * when `POSTGRES_URL` is set (`pnpm test:postgres`, which starts its own server).
 */
import { createHmac, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { organization, twoFactor } from 'better-auth/plugins'
import { buildConfig, getPayload, handleEndpoints, type CollectionConfig, type Config, type Plugin } from 'payload'
import {
  allowSessionOrPermission,
  betterAuthCollections,
  betterAuthStrategy,
  canUpdateOwnFields,
  createBetterAuthPlugin,
  hasAdminRoles,
  isAdmin,
  isAdminOrSelf,
  payloadAdapter,
  payloadBetterAuth,
  type PayloadWithAuth,
  requirePermission,
} from '../../src/index.js'

// Payload creates tables once per process. Several sites here share one, each with its own database.
process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'

export const ORIGIN = 'http://localhost:3000'
export type IDType = 'serial' | 'uuid'

async function database(idType: IDType, transactions?: boolean): Promise<Config['db']> {
  const ids = idType === 'uuid' ? { idType } : {}
  const server = process.env.POSTGRES_URL
  if (!server) {
    // Transactions open a second connection, which an in-memory database doesn't share.
    return transactions
      ? sqliteAdapter({ client: { url: `file:${join(tmpdir(), `better-auth-${randomUUID()}.db`)}` }, transactionOptions: {}, ...ids })
      : sqliteAdapter({ client: { url: ':memory:' }, ...ids })
  }
  const { postgresAdapter } = await import('@payloadcms/db-postgres')
  return postgresAdapter({
    // The adapter creates the database.
    pool: { connectionString: `${server}/test_${randomUUID().replaceAll('-', '')}` },
    ...(transactions === false && { transactionOptions: false as const }),
    ...ids,
  })
}

/** A browser: it keeps cookies between requests. */
export class Browser {
  private cookies = new Map<string, string>()

  constructor(private readonly handle: (request: Request) => Promise<Response>) {}

  get cookie() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async fetch(path: string, { body, form, headers, method = body || form ? 'POST' : 'GET' }: {
    body?: unknown
    form?: Record<string, string>
    headers?: Record<string, string>
    method?: string
  } = {}) {
    const response = await this.handle(new Request(`${ORIGIN}/api${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        host: new URL(ORIGIN).host,
        ...(this.cookies.size > 0 ? { cookie: this.cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined,
    }))
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
      if (value === '' || /max-age=0/i.test(cookie)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await response.text()
    const json = text && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null
    return { status: response.status, headers: response.headers, json }
  }

  async signUp(name: string) {
    const email = `${name}@example.test`
    const { status, json } = await this.fetch('/auth/sign-up/email', { body: { email, name, password: PASSWORD } })
    if (status !== 200) throw new Error(`sign-up failed: ${status} ${JSON.stringify(json)}`)
    return { id: json.user.id as string, email }
  }
}

export const PASSWORD = 'correct horse battery staple'

/** The code an authenticator app shows for a `otpauth://` address (RFC 6238). */
export function totpCode(uri: string): string {
  const base32 = new URL(uri).searchParams.get('secret')!.replace(/=+$/, '')
  const bits = [...base32].map((char) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const hash = createHmac('sha1', key).update(step).digest()
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** The users collection of the quick start. */
export const quickStartAccess: CollectionConfig['access'] = {
  read: isAdminOrSelf(),
  create: isAdmin(),
  update: canUpdateOwnFields({ allowedFields: ['name'] }),
  delete: isAdmin(),
  admin: hasAdminRoles(),
}

type SiteOptions = {
  directHandler?: boolean
  oneCall?: 'existing' | 'generated'
  adminOptions?: Parameters<typeof createBetterAuthPlugin>[0]['admin']
  usersVersions?: CollectionConfig['versions']
  authBasePath?: string
  disabledPaths?: BetterAuthOptions['disabledPaths']
  usersSlug?: string
  userModelName?: string
  usersAccess?: CollectionConfig['access']
  usersHooks?: CollectionConfig['hooks']
  collections?: Parameters<typeof betterAuthCollections>[0]
  plugins?: NonNullable<BetterAuthOptions['plugins']>
  /** Payload plugins that come after ours. */
  latePlugins?: Plugin[]
  /** Not what the database does by default: Postgres uses transactions, SQLite doesn't. */
  transactions?: boolean
  additionalFields?: NonNullable<NonNullable<BetterAuthOptions['user']>['additionalFields']>
  apiKeyConfigs?: Parameters<typeof apiKey>[0]
  cookies?: NonNullable<BetterAuthOptions['advanced']>['cookies']
  disableOriginCheck?: NonNullable<BetterAuthOptions['advanced']>['disableOriginCheck']
  inferBaseURL?: boolean
  trustedOrigins?: BetterAuthOptions['trustedOrigins']
  session?: BetterAuthOptions['session']
  secondaryStorage?: BetterAuthOptions['secondaryStorage']
  usersFields?: CollectionConfig['fields']
}

export async function startSite(idType: IDType, {
  directHandler, oneCall = directHandler ? 'existing' : undefined, adminOptions, usersVersions, usersAccess = quickStartAccess, usersHooks, collections, usersSlug, userModelName, plugins = [], latePlugins = [], additionalFields, apiKeyConfigs,
  authBasePath, disabledPaths, transactions, cookies, session, secondaryStorage, usersFields = [], trustedOrigins = [ORIGIN], disableOriginCheck, inferBaseURL,
}: SiteOptions = {}) {
  const betterAuthOptions = {
    baseURL: inferBaseURL ? undefined : ORIGIN,
    secret: 'better-auth-secret-for-the-integration-tests',
    trustedOrigins,
    advanced: { cookies, disableOriginCheck },
    basePath: authBasePath && `/api${authBasePath}`,
    disabledPaths,
    user: {
      modelName: userModelName,
      additionalFields: oneCall === 'generated' ? additionalFields : { role: { type: 'string', defaultValue: 'user', input: false }, ...additionalFields },
      deleteUser: { enabled: true },
    },
    emailAndPassword: { enabled: true },
    session,
    secondaryStorage,
    rateLimit: { enabled: false },
    plugins: [
      organization(),
      twoFactor(),
      apiKey(apiKeyConfigs ?? { apiKeyHeaders: ['x-api-key', 'x-partner-key'], enableSessionForAPIKeys: true, rateLimit: { enabled: false } }),
      passkey({ rpID: 'localhost', rpName: 'Test', origin: ORIGIN }),
      ...plugins,
    ],
  } satisfies BetterAuthOptions

  const userSlug = usersSlug ?? (collections?.usePlural === false ? 'user' : 'users')
  const key = randomUUID()
  const config = await buildConfig({
    secret: 'payload-secret-for-the-integration-tests',
    telemetry: false,
    logger: { options: { level: 'error' } },
    admin: { ...(!oneCall && { user: userSlug }), importMap: { autoGenerate: false } },
    typescript: { autoGenerate: false },
    db: await database(idType, transactions),
    collections: [
      ...(oneCall === 'generated' ? [] : oneCall === 'existing' && !directHandler ? [{ slug: userSlug, fields: usersFields, versions: usersVersions }] : [{
        slug: userSlug,
        auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy({ idType: idType === 'uuid' ? 'text' : 'number' })] },
        access: usersAccess,
        hooks: usersHooks,
        fields: [
          { name: 'email', type: 'email', required: true, unique: true },
          { name: 'emailVerified', type: 'checkbox', defaultValue: false },
          { name: 'name', type: 'text' },
          { name: 'image', type: 'text' },
          ...(!usersFields.some(f => 'name' in f && f.name === 'role') ? [
            { name: 'role', type: 'select' as const, defaultValue: 'user', options: ['user', 'admin'] },
          ] : []),
          ...usersFields,
        ],
      } satisfies CollectionConfig]),
      {
        slug: 'notes',
        access: {
          read: requirePermission('notes', 'read', { allowAuthenticatedUsers: true }),
          create: allowSessionOrPermission('notes', 'write'),
          update: ({ req }) => (req.user as { organizationRole?: string } | null)?.organizationRole === 'owner',
          delete: isAdmin(),
        },
        fields: [{ name: 'title', type: 'text' }],
      },
      {
        slug: 'articles',
        fields: [{ name: 'author', type: 'relationship', relationTo: userSlug, required: true }],
      },
    ],
    plugins: [
      ...(oneCall ? [payloadBetterAuth({ ...collections, autoRegisterEndpoints: !directHandler, authBasePath, admin: adminOptions, options: betterAuthOptions, auth: options => betterAuth(options) })] : [
        betterAuthCollections({ betterAuthOptions, skipCollections: ['user'], ...collections }),
        createBetterAuthPlugin({
          authBasePath,
          admin: { ...adminOptions, betterAuthOptions },
          createAuth: (payload) => betterAuth({
            ...betterAuthOptions,
            database: payloadAdapter({ payloadClient: payload }),
            advanced: { cookies, disableOriginCheck, database: { generateId: idType } },
          }),
        }),
      ]),
      ...latePlugins,
    ],
  })
  const payload = await getPayload({ config, key })
  return {
    payload,
    browser: () => new Browser((request) => directHandler && new URL(request.url).pathname.startsWith('/api/auth/')
      ? (payload as PayloadWithAuth).betterAuth.handler(request)
      : handleEndpoints({ config, request, payloadInstanceCacheKey: key })),
  }
}
