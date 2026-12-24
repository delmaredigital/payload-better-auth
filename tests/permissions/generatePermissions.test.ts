import type { CollectionConfig } from 'payload'
import { expect, it } from 'vitest'
import { generateCollectionPermissions } from '../../src/utils/generatePermissions.js'

const collections = [
  'pages', 'users', 'sessions', 'accounts', 'verifications', 'twoFactors', 'apikeys', 'passkeys', 'passkey', 'organizations',
  'payload-jobs', 'payload-folders', 'payload-migrations',
].map((slug) => ({ slug, fields: [] }) as CollectionConfig)
const hidden = (value: unknown) => ({ slug: `hidden-${typeof value}`, fields: [], admin: { hidden: value } }) as CollectionConfig
const slugs = (exclude?: string[]) =>
  generateCollectionPermissions([...collections, hidden(true), hidden(() => true)], exclude).map(({ slug }) => slug)

it('offers new keys only collections that a key can open, and that people see', () => {
  expect(slugs()).toEqual(['pages', 'users', 'organizations', 'hidden-function'])
})

it("uses the site's own list instead, as it is", () => {
  expect(slugs(['pages', 'users'])).toEqual([...collections.map(({ slug }) => slug).slice(2), 'hidden-boolean', 'hidden-function'])
})
