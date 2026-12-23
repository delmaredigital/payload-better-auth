/**
 * A whole site, as the README sets one up: real Payload, real Better Auth, and
 * every request through Payload's own REST handler. SQLite in memory, or Postgres
 * when `POSTGRES_URL` is set (`pnpm test:postgres`, which starts its own server).
 */
import { randomUUID } from 'node:crypto'
import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { organization, twoFactor } from 'better-auth/plugins'
import { buildConfig, getPayload, handleEndpoints, type Config } from 'payload'
import {
  allowSessionOrPermission,
  betterAuthCollections,
  betterAuthStrategy,
  createBetterAuthPlugin,
  isAdmin,
  isAdminOrSelf,
  payloadAdapter,
  requirePermission,
} from '../../src/index.js'

// Payload creates tables once per process. Several sites here share one, each with its own database.
process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'

export const ORIGIN = 'http://localhost:3000'
export type IDType = 'serial' | 'uuid'

async function database(idType: IDType): Promise<Config['db']> {
  const ids = idType === 'uuid' ? { idType } : {}
  const server = process.env.POSTGRES_URL
  if (!server) return sqliteAdapter({ client: { url: ':memory:' }, ...ids })
  const { postgresAdapter } = await import('@payloadcms/db-postgres')
  // The adapter creates the database.
  return postgresAdapter({ pool: { connectionString: `${server}/test_${randomUUID().replaceAll('-', '')}` }, ...ids })
}

/** A browser: it keeps cookies between requests. */
export class Browser {
  private cookies = new Map<string, string>()

  constructor(private readonly handle: (request: Request) => Promise<Response>) {}

  get cookie() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async fetch(path: string, { body, headers, method = body ? 'POST' : 'GET' }: {
    body?: unknown
    headers?: Record<string, string>
    method?: string
  } = {}) {
    const response = await this.handle(new Request(`${ORIGIN}/api${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        ...(this.cookies.size > 0 ? { cookie: this.cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    }))
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
      if (value === '' || /max-age=0/i.test(cookie)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await response.text()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, headers: response.headers, json: (text ? JSON.parse(text) : null) as any }
  }

  async signUp(name: string) {
    const email = `${name}@example.test`
    const { status, json } = await this.fetch('/auth/sign-up/email', { body: { email, name, password: PASSWORD } })
    if (status !== 200) throw new Error(`sign-up failed: ${status} ${JSON.stringify(json)}`)
    return { id: json.user.id as string, email }
  }
}

export const PASSWORD = 'correct horse battery staple'

export async function startSite(idType: IDType) {
  const betterAuthOptions = {
    user: { additionalFields: { role: { type: 'string', defaultValue: 'user', input: false } } },
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    plugins: [
      organization(),
      twoFactor(),
      apiKey({ enableSessionForAPIKeys: true, rateLimit: { enabled: false } }),
      passkey({ rpID: 'localhost', rpName: 'Test', origin: ORIGIN }),
    ],
  } satisfies BetterAuthOptions

  const key = randomUUID()
  const config = await buildConfig({
    secret: 'payload-secret-for-the-integration-tests',
    telemetry: false,
    logger: { options: { level: 'error' } },
    admin: { user: 'users', importMap: { autoGenerate: false } },
    typescript: { autoGenerate: false },
    db: await database(idType),
    collections: [
      {
        slug: 'users',
        auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy({ idType: idType === 'uuid' ? 'text' : 'number' })] },
        access: { read: isAdminOrSelf(), update: isAdminOrSelf(), create: isAdmin(), delete: isAdmin() },
        fields: [
          { name: 'email', type: 'email', required: true, unique: true },
          { name: 'emailVerified', type: 'checkbox', defaultValue: false },
          { name: 'name', type: 'text' },
          { name: 'image', type: 'text' },
          { name: 'role', type: 'select', defaultValue: 'user', options: ['user', 'admin'] },
        ],
      },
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
    ],
    plugins: [
      betterAuthCollections({ betterAuthOptions, skipCollections: ['user'] }),
      createBetterAuthPlugin({
        admin: { betterAuthOptions },
        createAuth: (payload) => betterAuth({
          ...betterAuthOptions,
          database: payloadAdapter({ payloadClient: payload }),
          advanced: { database: { generateId: idType } },
          baseURL: ORIGIN,
          secret: 'better-auth-secret-for-the-integration-tests',
          trustedOrigins: [ORIGIN],
        }),
      }),
    ],
  })
  const payload = await getPayload({ config, key })
  return {
    payload,
    browser: () => new Browser((request) => handleEndpoints({ config, request, payloadInstanceCacheKey: key })),
  }
}
