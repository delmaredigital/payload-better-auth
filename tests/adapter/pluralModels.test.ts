import { describe, it, expect, vi } from 'vitest'
import { jwt } from 'better-auth/plugins'
import type { BetterAuthOptions } from 'better-auth'
import type { BasePayload } from 'payload'
import { payloadAdapter } from '../../src/adapter/index.js'
import { pluralize } from '../../src/adapter/collections.js'
import { createMockPayload } from './mocks.js'

const options = (jwks?: { modelName: string }): BetterAuthOptions => ({
  database: {} as any,
  baseURL: 'http://localhost:3000',
  secret: 'test-secret',
  advanced: { database: { generateId: 'serial' } },
  plugins: [jwt(jwks ? { schema: { jwks } } : undefined)],
})

const queriedCollection = async (jwks?: { modelName: string }) => {
  const mp = createMockPayload({ documents: {} })
  await payloadAdapter({ payloadClient: mp as BasePayload })(options(jwks)).findMany({
    model: 'jwks',
  })
  return vi.mocked(mp.find).mock.calls[0][0].collection
}

describe('models that already end in s', () => {
  it('queries `jwks` with the jwt plugin at its defaults', async () => {
    expect(await queriedCollection()).toBe('jwks')
  })

  it('queries `jwks` when the model is renamed to the singular `jwk`', async () => {
    expect(await queriedCollection({ modelName: 'jwk' })).toBe('jwks')
  })

  it.each(['class', 'clas', 'jwks', 'jwkss', 'address', 'foo', 'bus'])(
    'modelName `%s` queries the slug betterAuthCollections generates',
    async (modelName) => {
      expect(await queriedCollection({ modelName })).toBe(pluralize(modelName))
    },
  )
})

it('resolves singular jwks and custom model names with a lazy client', async () => {
  const payload = createMockPayload()
  Object.assign(payload, { config: { custom: { betterAuth: { usePlural: false } } } })
  for (const modelName of ['jwks', 'class', 'jwk']) {
    await payloadAdapter({ payloadClient: async () => payload })(options({ modelName })).findMany({ model: 'jwks' })
    expect(vi.mocked(payload.find).mock.lastCall?.[0].collection).toBe(modelName)
  }
})

it.each([true, false])('uses the configured modelName for relationship targets (usePlural %s)', async usePlural => {
  const { betterAuthCollections } = await import('../../src/adapter/collections.js')
  const config = betterAuthCollections({
    usePlural, skipCollections: [], betterAuthOptions: { user: { modelName: 'person' } },
  })({ collections: [] } as never)
  const session = config.collections.find(c => c.slug === (usePlural ? 'sessions' : 'session'))
  expect(session.fields).toContainEqual(expect.objectContaining({ name: 'user', relationTo: usePlural ? 'persons' : 'person' }))
})
