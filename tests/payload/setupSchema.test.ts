import { randomUUID } from 'node:crypto'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { buildConfig, getPayload, type CollectionConfig } from 'payload'
import { betterAuthCollections, betterAuthStrategy, createBetterAuthPlugin, payloadAdapter, payloadBetterAuth } from '../../src/index.js'
import { fullPlugins } from '../collections/fullPlugins.js'
import { quickStartAccess, type IDType } from './site.js'

type Setup = 'manual' | 'existing' | 'generated'
type Database = 'sqlite' | 'postgres'

// An independent copy of the documented collection. On Payload 4 a site that
// omits versions/authorship inherits the site's defaults and must keep them.
function readmeUsers(idType: IDType, keepDefaults: boolean, augmentRole: boolean): CollectionConfig {
  return {
    slug: 'users',
    ...(!keepDefaults && { versions: false, authorship: false }),
    auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy({ idType: idType === 'serial' ? 'number' : 'text' })] },
    access: quickStartAccess,
    fields: [
      { name: 'email', type: 'email', required: true, unique: true },
      { name: 'emailVerified', type: 'checkbox', defaultValue: false },
      { name: 'name', type: 'text' },
      { name: 'image', type: 'text' },
      ...(augmentRole ? [] : [{ name: 'role', type: 'select' as const, defaultValue: 'user', options: [{ label: 'User', value: 'user' }, { label: 'Admin', value: 'admin' }] }]),
    ],
  }
}

async function schema(setup: Setup, engine: Database, idType: IDType, full: boolean, keepDefaults: boolean) {
  const dbOptions = idType === 'uuid' ? { idType } : {}
  const options = {
    ...(setup === 'generated' && !full ? {} : {
      user: { additionalFields: { role: { type: 'string' as const, defaultValue: 'user', input: false } } },
    }),
    emailAndPassword: { enabled: true },
    plugins: full ? fullPlugins() : [],
  } satisfies BetterAuthOptions
  const config = await buildConfig({
    secret: 'schema-comparison-test-secret', telemetry: false, logger: { options: { level: 'error' } },
    typescript: { autoGenerate: false }, admin: { importMap: { autoGenerate: false } },
    db: engine === 'sqlite'
      ? sqliteAdapter({ client: { url: ':memory:' }, ...dbOptions })
      : postgresAdapter({ pool: {}, ...dbOptions }),
    // In the full generated case the admin plugin declares role, so both generators augment it.
    // The existing-collection comparison keeps the site's explicit select in both setups.
    collections: setup === 'generated' ? [] : [readmeUsers(idType, keepDefaults, full && !keepDefaults)],
    plugins: setup === 'manual'
      ? [betterAuthCollections({ betterAuthOptions: options }), createBetterAuthPlugin({
          admin: { betterAuthOptions: options },
          createAuth: payload => betterAuth({ ...options, database: payloadAdapter({ payloadClient: payload }), advanced: { database: { generateId: idType } } }),
        })]
      : [payloadBetterAuth({ options, auth: options => betterAuth(options) })],
  })
  const payload = await getPayload({ config, key: randomUUID(), disableDBConnect: true, disableOnInit: true })
  try {
    const db = payload.db as ReturnType<ReturnType<typeof postgresAdapter>['init']>
    const kit = await db.requireDrizzleKit()
    const sql = await kit.generateMigration(await kit.generateDrizzleJson({}), await kit.generateDrizzleJson(db.schema))
    // Payload attaches functions to sanitized fields. Compare their presence and all
    // serializable field settings, including nested fields, column names and access.
    const collections = config.collections.map(({ slug, fields, indexes, versions, hooks, access, ...rest }) => ({
      slug, fields: JSON.parse(JSON.stringify(fields, (_k, v) => typeof v === 'function' ? '<function>' : v)),
      indexes, versions, authorship: Reflect.get(rest, 'authorship'),
      hooks: Object.fromEntries(Object.entries(hooks).map(([k, v]) => [k, v.length])),
      access: Object.keys(access).filter(k => typeof Reflect.get(access, k) === 'function').sort(),
    }))
    expect(sql.join('\n')).toMatch(/CREATE TABLE [`"]users[`"]/i)
    return { collections, sql }
  } finally {
    await payload.destroy()
  }
}

describe.each(['sqlite', 'postgres'] as const)('%s migration schema', engine => {
  describe.each(['serial', 'uuid'] as const)('%s ids', idType => {
    it.each([false, true])('preserves the README site with full snapshot plugins = %s', async full => {
      // Switching plugins alone preserves even Payload 4's implicit version tables.
      expect(await schema('existing', engine, idType, full, true))
        .toEqual(await schema('manual', engine, idType, full, true))
      expect(await schema('generated', engine, idType, full, false))
        .toEqual(await schema('manual', engine, idType, full, false))
    }, 60_000)
  })
})
