import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import { twoFactor } from 'better-auth/plugins'
import type { CollectionConfig, Config } from 'payload'
import { expect, it } from 'vitest'
import { betterAuthCollections } from '../../src/index.js'
import { generateCollectionPermissions } from '../../src/utils/generatePermissions.js'

const collection = (slug: string, admin: object = {}) => ({ slug, fields: [], admin }) as CollectionConfig
const own = ['pages', 'users', 'payload-jobs', 'payload-folders'].map((slug) => collection(slug))
const hidden = (value: unknown) => collection(`hidden-${typeof value}`, { hidden: value })
const slugs = (collections: CollectionConfig[], exclude?: string[]) =>
  generateCollectionPermissions(collections, exclude).map(({ slug }) => slug)
const site = async (collections: CollectionConfig[], options: Parameters<typeof betterAuthCollections>[0] = {}) =>
  (await betterAuthCollections({ betterAuthOptions: { plugins: [twoFactor(), apiKey(), passkey()] }, ...options })({ collections } as Config)).collections!

it('offers new keys only collections that a key can open, and that people see', async () => {
  const all = await site([...own, hidden(true), hidden(() => true)])
  expect(all.map(({ slug }) => slug)).toEqual(expect.arrayContaining(['sessions', 'accounts', 'verifications', 'twoFactors', 'apikeys', 'passkeys']))
  expect(slugs(all)).toEqual(['pages', 'users', 'hidden-function'])
})

it("offers a site's own collections, whatever Better Auth calls its tables", async () => {
  // A session of a conference, an account of a customer: Better Auth's are the plural ones here
  const names = ['session', 'account', 'verification', 'passkey', 'apikey']
  expect(slugs(await site(names.map((slug) => collection(slug))))).toEqual(names)
  // No passkey plugin, so this one is the site's
  expect(slugs(await site([collection('passkeys')], { betterAuthOptions: {} }))).toEqual(['passkeys'])
})

it('knows the slugs that Better Auth has on this site', async () => {
  expect(slugs(await site([collection('sessions')], { usePlural: false }))).toEqual(['sessions'])
  const renamed = { betterAuthOptions: { session: { modelName: 'login' }, plugins: [apiKey({ schema: { apikey: { modelName: 'token' } } })] } }
  expect(slugs(await site([collection('sessions'), collection('apikeys')], renamed))).toEqual(['sessions', 'apikeys'])
  // Also when the site defines the collection itself, or changes the one it gets
  expect(slugs(await site([collection('sessions')], { skipCollections: ['user', 'session'] }))).toEqual([])
  expect(slugs(await site([], { customizeCollection: (_, { custom: _custom, ...rest }) => rest }))).toEqual([])
})

it('goes by the usual names where the collections were not made by the plugin', () => {
  expect(slugs(['pages', 'account', 'sessions', 'accounts', 'verifications', 'twoFactors', 'apikeys', 'api-keys', 'passkeys'].map((slug) => collection(slug)))).toEqual(['pages', 'account'])
})

it("uses the site's own list instead, as it is", async () => {
  const all = await site([...own, hidden(true)])
  expect(slugs(all, ['pages', 'users'])).toEqual(all.map(({ slug }) => slug).filter((slug) => slug !== 'pages' && slug !== 'users'))
})
