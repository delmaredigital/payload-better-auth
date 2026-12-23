/** The quick start as a real app. `sh scripts/test-next-app.sh 3` (or 4) builds and starts it. */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import {
  betterAuthCollections, betterAuthStrategy, canUpdateOwnFields, createBetterAuthPlugin, hasAdminRoles, isAdmin, isAdminOrSelf, payloadAdapter,
} from '@delmaredigital/payload-better-auth'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { twoFactor } from 'better-auth/plugins'
import { buildConfig } from 'payload'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const origin = `http://localhost:${process.env.PORT ?? 3000}`

const rsc = '@delmaredigital/payload-better-auth/rsc'
const forMajor = process.env.PAYLOAD_MAJOR === '4' ? '/payload-4' : ''

const betterAuthOptions = {
  user: { additionalFields: { role: { type: 'string', defaultValue: 'user', input: false } } },
  emailAndPassword: { enabled: true },
  plugins: [twoFactor(), apiKey({ enableSessionForAPIKeys: true }), passkey({ rpID: 'localhost', rpName: 'Test', origin })],
} satisfies BetterAuthOptions

export default buildConfig({
  secret: 'only-for-this-test-app-0123456789',
  telemetry: false,
  admin: {
    user: 'users',
    importMap: { baseDir: dirname },
    // The plugin adds the API keys page. These two are for sites to add.
    components: {
      views: {
        twoFactor: { path: '/security/two-factor', Component: `${rsc}${forMajor}#TwoFactorView` },
        passkeys: { path: '/security/passkeys', Component: `${rsc}/passkey${forMajor}#PasskeysView` },
      },
    },
  },
  typescript: { autoGenerate: false },
  db: sqliteAdapter({ client: { url: `file:${path.resolve(dirname, '..', 'app.db')}` } }),
  collections: [{
    slug: 'users',
    auth: { disableLocalStrategy: true, strategies: [betterAuthStrategy()] },
    access: {
      read: isAdminOrSelf(),
      create: isAdmin(),
      update: canUpdateOwnFields({ allowedFields: ['name'] }),
      delete: isAdmin(),
      admin: hasAdminRoles(),
    },
    fields: [
      { name: 'email', type: 'email', required: true, unique: true },
      { name: 'emailVerified', type: 'checkbox', defaultValue: false },
      { name: 'name', type: 'text' },
      { name: 'image', type: 'text' },
      { name: 'role', type: 'select', defaultValue: 'user', options: ['user', 'admin'] },
    ],
  }],
  plugins: [
    betterAuthCollections({ betterAuthOptions, skipCollections: ['user'] }),
    createBetterAuthPlugin({
      admin: { betterAuthOptions },
      createAuth: (payload) => betterAuth({
        ...betterAuthOptions,
        database: payloadAdapter({ payloadClient: payload }),
        advanced: { database: { generateId: 'serial' } },
        baseURL: origin,
        secret: 'only-for-this-test-app-9876543210',
        trustedOrigins: [origin],
      }),
    }),
  ],
})
