/**
 * Tests for the Payload adapter
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { payloadAdapter, detectDbType, resolveIdType } from '../../src/adapter/index.js'
import { createMockPayload, resetMockPayload } from './mocks.js'
import type { BasePayload } from 'payload'
import type { BetterAuthOptions } from 'better-auth'

function mockPayloadDb(dbName: string): BasePayload {
  return { db: { name: dbName } } as unknown as BasePayload
}

describe('detectDbType', () => {
  it('detects mongodb from mongoose adapter', () => {
    expect(detectDbType(mockPayloadDb('mongoose'))).toBe('mongodb')
  })

  it('detects mongodb from mongo adapter', () => {
    expect(detectDbType(mockPayloadDb('mongo'))).toBe('mongodb')
  })

  it('detects sqlite', () => {
    expect(detectDbType(mockPayloadDb('sqlite'))).toBe('sqlite')
  })

  it('returns postgres for vercel-postgres', () => {
    expect(detectDbType(mockPayloadDb('vercel-postgres'))).toBe('postgres')
  })

  it('returns postgres for postgres', () => {
    expect(detectDbType(mockPayloadDb('postgres'))).toBe('postgres')
  })

  it('defaults to postgres when db.name is missing', () => {
    expect(detectDbType({ db: {} } as unknown as BasePayload)).toBe('postgres')
  })

  it('defaults to postgres when db is undefined', () => {
    expect(detectDbType({} as unknown as BasePayload)).toBe('postgres')
  })
})

describe('resolveIdType', () => {
  const emptyOptions = {} as BetterAuthOptions

  it('returns text for mongodb regardless of explicit idType', () => {
    expect(resolveIdType('mongodb', emptyOptions, 'number')).toBe('text')
  })

  it('returns text for mongodb with no explicit idType', () => {
    expect(resolveIdType('mongodb', emptyOptions)).toBe('text')
  })

  it('returns number for postgres when generateId is undefined', () => {
    expect(resolveIdType('postgres', emptyOptions)).toBe('number')
  })

  it('returns number for postgres when generateId is serial', () => {
    const options = {
      advanced: { database: { generateId: 'serial' } },
    } as unknown as BetterAuthOptions
    expect(resolveIdType('postgres', options)).toBe('number')
  })

  it('returns text for postgres with non-serial generateId', () => {
    const options = {
      advanced: { database: { generateId: true } },
    } as unknown as BetterAuthOptions
    expect(resolveIdType('postgres', options)).toBe('text')
  })

  it('respects explicit idType override for postgres', () => {
    expect(resolveIdType('postgres', emptyOptions, 'text')).toBe('text')
  })

  it('returns number for sqlite when generateId is undefined', () => {
    expect(resolveIdType('sqlite', emptyOptions)).toBe('number')
  })
})

describe('payloadAdapter', () => {
  const mockPayload = createMockPayload({
    documents: {
      users: [
        { id: '1', email: 'user1@example.com', name: 'User One' },
        { id: '2', email: 'user2@example.com', name: 'User Two' },
      ],
      sessions: [
        { id: 's1', userId: '1', token: 'token1', expiresAt: new Date() },
      ],
      accounts: [],
      verifications: [],
    },
  })

  const betterAuthOptions: BetterAuthOptions = {
    database: {} as any,
    baseURL: 'http://localhost:3000',
    secret: 'test-secret',
    // Use serial IDs (Payload default) to suppress warning in tests
    advanced: {
      database: {
        generateId: 'serial',
      },
    },
  }

  beforeEach(() => {
    resetMockPayload(mockPayload)
  })

  describe('initialization', () => {
    it('should create an adapter factory', () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      expect(typeof factory).toBe('function')
    })

    it('should return an adapter when called with options', () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)
      expect(adapter).toBeDefined()
      expect(adapter.id).toBe('payload-adapter')
    })

    it('should support lazy payload client initialization', async () => {
      const lazyPayload = vi.fn().mockResolvedValue(mockPayload)

      const factory = payloadAdapter({
        payloadClient: lazyPayload,
      })

      const adapter = factory(betterAuthOptions)

      // Trigger an operation to resolve the client
      await adapter.findOne({
        model: 'user',
        where: [{ field: 'id', value: '1', operator: 'eq' }],
      })

      expect(lazyPayload).toHaveBeenCalledTimes(1)
    })
  })

  describe('ID type auto-detection', () => {
    it('should detect number ID type when generateId is serial', () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory({
        ...betterAuthOptions,
        advanced: {
          database: {
            generateId: 'serial',
          },
        },
      })

      expect(adapter).toBeDefined()
    })

    it('should default to number ID type and warn when generateId is undefined', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const optionsWithoutGenerateId: BetterAuthOptions = {
        database: {} as any,
        baseURL: 'http://localhost:3000',
        secret: 'test-secret',
      }

      const adapter = factory(optionsWithoutGenerateId)
      expect(adapter).toBeDefined()

      // Warning is expected: Better Auth's factory needs `generateId: 'serial'`
      // to coerce relationship FK values to numbers when Payload uses SERIAL IDs.
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('generateId')
      )

      consoleSpy.mockRestore()
    })

    it('should warn when idType is explicitly number but generateId is incompatible', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // User explicitly forces number IDs via adapterConfig
      const factory = payloadAdapter({
        payloadClient: mockPayload,
        adapterConfig: {
          idType: 'number', // Explicit override
        },
      })

      // But also sets generateId to something incompatible with number IDs
      const optionsWithCustomId: BetterAuthOptions = {
        database: {} as any,
        baseURL: 'http://localhost:3000',
        secret: 'test-secret',
        advanced: {
          database: {
            generateId: () => 'custom-uuid', // Incompatible with SERIAL IDs
          },
        },
      }

      const adapter = factory(optionsWithCustomId)
      expect(adapter).toBeDefined()

      // Warning should appear because explicit idType: 'number' conflicts with generateId
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('generateId')
      )

      consoleSpy.mockRestore()
    })

    it('should respect explicit idType config', () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
        adapterConfig: {
          idType: 'number',
        },
      })

      const adapter = factory(betterAuthOptions)
      expect(adapter).toBeDefined()
    })

    it('should warn when modelName appears to be already plural', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      // Use plural modelName which should trigger warning
      const optionsWithPluralModelName: BetterAuthOptions = {
        ...betterAuthOptions,
        user: {
          modelName: 'users', // Already plural - should warn
        },
      }

      const adapter = factory(optionsWithPluralModelName)
      expect(adapter).toBeDefined()

      // Warning should appear about plural modelName
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("modelName 'users'")
      )
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('appears to be plural')
      )

      consoleSpy.mockRestore()
    })
  })

  describe('create', () => {
    it('should create a document', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const result = await adapter.create({
        model: 'user',
        data: {
          email: 'new@example.com',
          name: 'New User',
        },
      })

      expect(result).toBeDefined()
      expect(result.email).toBe('new@example.com')
      expect(mockPayload.create).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          data: expect.objectContaining({
            email: 'new@example.com',
          }),
        })
      )
    })

    // M7: create returns the raw Payload result (not input merged over it). The
    // factory must map Payload field names back to Better Auth names on output,
    // so a session's reference field comes back as `userId`, not `user`.
    it('returns Better Auth field names for reference fields on create', async () => {
      const factory = payloadAdapter({ payloadClient: mockPayload })
      const adapter = factory(betterAuthOptions)

      const result = await adapter.create({
        model: 'session',
        data: { userId: '1', token: 'tok', expiresAt: new Date() },
      })

      expect((result as Record<string, unknown>).userId).toBeDefined()
      expect((result as Record<string, unknown>).user).toBeUndefined()
    })

    it('should use custom collection name from BetterAuthOptions', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      // Custom collection names are configured at Better Auth level
      // Note: With usePlural: true, provide singular names (they get pluralized)
      const adapter = factory({
        ...betterAuthOptions,
        user: {
          modelName: 'member',  // Singular - becomes 'members' with usePlural
        },
      })

      await adapter.create({
        model: 'user',
        data: { email: 'test@example.com' },
      })

      expect(mockPayload.create).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'members',
        })
      )
    })
  })

  describe('findOne', () => {
    it('should find a document by ID', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const result = await adapter.findOne({
        model: 'user',
        where: [{ field: 'id', value: '1', operator: 'eq' }],
      })

      expect(result).toBeDefined()
      expect(mockPayload.findByID).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          id: 1, // Number because generateId: 'serial'
        })
      )
    })

    it('should return null for non-existent document', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const result = await adapter.findOne({
        model: 'user',
        where: [{ field: 'id', value: 'non-existent', operator: 'eq' }],
      })

      expect(result).toBeNull()
    })

    it('should find document by other fields using find', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const result = await adapter.findOne({
        model: 'user',
        where: [{ field: 'email', value: 'user1@example.com', operator: 'eq' }],
      })

      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          where: { email: { equals: 'user1@example.com' } },
          limit: 1,
        })
      )
    })
  })

  describe('findMany', () => {
    it('should find multiple documents', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const results = await adapter.findMany({
        model: 'user',
        limit: 10,
      })

      expect(Array.isArray(results)).toBe(true)
      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          limit: 10,
        })
      )
    })

    it('should apply where clause', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      await adapter.findMany({
        model: 'user',
        where: [{ field: 'name', value: 'User', operator: 'contains' }],
        limit: 10,
      })

      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { name: { contains: 'User' } },
        })
      )
    })

    it('should handle sorting', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      await adapter.findMany({
        model: 'user',
        limit: 10,
        sortBy: { field: 'createdAt', direction: 'desc' },
      })

      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({
          sort: '-createdAt',
        })
      )
    })

    // M8: the factory maps `where` field names (userId → user) but NOT sortBy;
    // the adapter must map the sort field itself or it sorts on a missing column.
    it('maps a renamed reference field in sortBy (userId → user)', async () => {
      const factory = payloadAdapter({ payloadClient: mockPayload })
      const adapter = factory(betterAuthOptions)

      await adapter.findMany({
        model: 'session',
        limit: 10,
        sortBy: { field: 'userId', direction: 'asc' },
      })

      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({ sort: 'user' })
      )
    })

    // H5: starts_with/ends_with narrow with `contains` at the DB, then anchor
    // exactly in a post-filter — so a substring-anywhere match is excluded.
    it('starts_with anchors the match (excludes mid-string substring matches)', async () => {
      const docs = [
        { id: '1', email: 'ali@test.com' }, // prefix match
        { id: '2', email: 'test@ali.com' }, // contains 'ali' but not a prefix
      ]
      const mp = createMockPayload({ documents: { users: docs } })
      const adapter = payloadAdapter({ payloadClient: mp })(betterAuthOptions)

      const res = await adapter.findMany({
        model: 'user',
        where: [{ field: 'email', value: 'ali', operator: 'starts_with' }],
      })
      expect((res as Array<{ id: string }>).map((d) => d.id)).toEqual(['1'])
    })

    it('ends_with anchors the match', async () => {
      const docs = [
        { id: '1', email: 'x@test.com' }, // ends with 'com'
        { id: '2', email: 'com@test.org' }, // contains 'com' but does not end with it
      ]
      const mp = createMockPayload({ documents: { users: docs } })
      const adapter = payloadAdapter({ payloadClient: mp })(betterAuthOptions)

      const res = await adapter.findMany({
        model: 'user',
        where: [{ field: 'email', value: 'com', operator: 'ends_with' }],
      })
      expect((res as Array<{ id: string }>).map((d) => d.id)).toEqual(['1'])
    })

    it('findOne with starts_with returns an actually-prefixed row, not a substring match', async () => {
      const docs = [
        { id: '1', email: 'test@ali.com' }, // contains but not prefix — must be skipped
        { id: '2', email: 'ali@test.com' }, // real prefix match
      ]
      const mp = createMockPayload({ documents: { users: docs } })
      const adapter = payloadAdapter({ payloadClient: mp })(betterAuthOptions)

      const res = await adapter.findOne({
        model: 'user',
        where: [{ field: 'email', value: 'ali', operator: 'starts_with' }],
      })
      expect((res as { id: string } | null)?.id).toBe('2')
    })

    // H4: page = floor(offset/limit)+1 is wrong unless offset is a multiple of
    // limit. For an aligned offset the page shortcut is used directly.
    it('uses the page shortcut for an offset that is a multiple of limit', async () => {
      const factory = payloadAdapter({ payloadClient: mockPayload })
      const adapter = factory(betterAuthOptions)

      await adapter.findMany({ model: 'user', limit: 2, offset: 4 })

      expect(mockPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 2, page: 3 })
      )
    })

    // H4: for a non-aligned offset, over-fetch from page 1 and slice to the
    // true offset so the correct rows are returned.
    it('over-fetches and slices for a non-aligned offset', async () => {
      const docs = Array.from({ length: 6 }, (_, i) => ({
        id: String(i),
        email: `u${i}@example.com`,
      }))
      const pagedPayload = createMockPayload({ documents: { users: docs } })
      const factory = payloadAdapter({ payloadClient: pagedPayload })
      const adapter = factory(betterAuthOptions)

      const result = await adapter.findMany({ model: 'user', limit: 2, offset: 3 })

      // Over-fetch: limit = offset + limit = 5, page 1.
      expect(pagedPayload.find).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 5, page: 1 })
      )
      // Sliced to rows starting at index 3: ids '3','4'.
      expect((result as Array<{ id: string }>).map((d) => d.id)).toEqual(['3', '4'])
    })
  })

  describe('update', () => {
    it('should update a document by ID', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const result = await adapter.update({
        model: 'user',
        where: [{ field: 'id', value: '1', operator: 'eq' }],
        update: { name: 'Updated Name' },
      })

      expect(result).toBeDefined()
      expect(mockPayload.update).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          id: 1, // Number because generateId: 'serial'
          data: expect.objectContaining({
            name: 'Updated Name',
          }),
        })
      )
    })

    // H6: BA reference adapters treat update-not-found as null, not a 500.
    it('returns null instead of throwing when the target row is gone', async () => {
      const factory = payloadAdapter({ payloadClient: mockPayload })
      const adapter = factory(betterAuthOptions)

      const result = await adapter.update({
        model: 'user',
        where: [{ field: 'id', value: '9999', operator: 'eq' }],
        update: { name: 'Nope' },
      })

      expect(result).toBeNull()
    })
  })

  describe('delete', () => {
    it('should delete a document by ID', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      await adapter.delete({
        model: 'user',
        where: [{ field: 'id', value: '1', operator: 'eq' }],
      })

      expect(mockPayload.delete).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
          id: 1, // Number because generateId: 'serial'
        })
      )
    })

    // H6: real Payload throws a 404 APIError on delete-by-id-not-found; that
    // must be swallowed (idempotent no-op), matching BA's reference adapters.
    it('swallows a 404 on delete-by-id (idempotent)', async () => {
      const notFound = Object.assign(new Error('Not Found'), { status: 404 })
      const throwingPayload = createMockPayload({
        documents: { users: [{ id: '1' }] },
        throwOn: { delete: notFound },
      })
      const factory = payloadAdapter({ payloadClient: throwingPayload })
      const adapter = factory(betterAuthOptions)

      await expect(
        adapter.delete({
          model: 'user',
          where: [{ field: 'id', value: '1', operator: 'eq' }],
        })
      ).resolves.toBeUndefined()
    })

    // Non-404 errors must still propagate.
    it('rethrows a non-404 error on delete-by-id', async () => {
      const boom = Object.assign(new Error('DB down'), { status: 500 })
      const throwingPayload = createMockPayload({
        documents: { users: [{ id: '1' }] },
        throwOn: { delete: boom },
      })
      const factory = payloadAdapter({ payloadClient: throwingPayload })
      const adapter = factory(betterAuthOptions)

      await expect(
        adapter.delete({
          model: 'user',
          where: [{ field: 'id', value: '1', operator: 'eq' }],
        })
      ).rejects.toThrow('DB down')
    })
  })

  describe('count', () => {
    it('should count documents', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      const count = await adapter.count({
        model: 'user',
      })

      expect(typeof count).toBe('number')
      expect(mockPayload.count).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'users',
        })
      )
    })

    it('should count with where clause', async () => {
      const factory = payloadAdapter({
        payloadClient: mockPayload,
      })

      const adapter = factory(betterAuthOptions)

      await adapter.count({
        model: 'user',
        where: [{ field: 'email', value: 'test', operator: 'eq' }],
      })

      expect(mockPayload.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { email: { equals: 'test' } },
        })
      )
    })
  })

  describe('debug logging', () => {
    it('should log operations when enableDebugLogs is true', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      const factory = payloadAdapter({
        payloadClient: mockPayload,
        adapterConfig: {
          enableDebugLogs: true,
        },
      })

      const adapter = factory(betterAuthOptions)

      await adapter.findOne({
        model: 'user',
        where: [{ field: 'id', value: '1', operator: 'eq' }],
      })

      // Debug logs are handled by Better Auth's debugLog function
      // We just verify the adapter was created with debug enabled
      expect(adapter).toBeDefined()

      consoleSpy.mockRestore()
    })
  })
})

describe('literal text lookups', () => {
  const model = 'user'
  const makeAdapter = () => {
    const users = ['xMay %_ Day', 'May %_ Day', 'MAY %_ DAY', 'May XX Day'].map((name, i) => ({ id: String(i + 1), name }))
    return payloadAdapter({ payloadClient: createMockPayload({ documents: { users } }) })({
      advanced: { database: { generateId: 'uuid' } },
    })
  }
  const where = [{ field: 'name', value: 'May %_', operator: 'starts_with' as const }]
  it('counts only a literal prefix', async () => {
    expect(await makeAdapter().count({ model, where })).toBe(1)
  })
  it.each(['update', 'updateMany', 'delete', 'deleteMany'] as const)('%s preserves substring-only matches', async method => {
    const adapter = makeAdapter()
    await adapter[method]({ model, where, update: { name: 'changed' } })
    expect(await adapter.findOne({ model, where: [{ field: 'id', value: '1' }] })).toMatchObject({ name: 'xMay %_ Day' })
    expect(await adapter.count({ model, where })).toBe(0)
  })
  it.each(['eq', 'in', 'ends_with', 'contains'] as const)('matches case-insensitive %s literally', async operator => {
    const value = operator === 'in' ? ['may %_ day'] : operator === 'eq' ? 'may %_ day' : '%_ day'
    const rows = await makeAdapter().findMany<{ id: string }>({ model, where: [{ field: 'name', mode: 'insensitive', operator, value }] })
    expect(rows.map(row => row.id)).toEqual(operator === 'eq' || operator === 'in' ? ['2', '3'] : ['1', '2', '3'])
  })
  it('names an unknown operator', async () => {
    await expect(makeAdapter().count({ model, where: [{ field: 'name', value: 'text', operator: 'typo' as never }] })).rejects.toThrow('typo')
  })
})

it('matches literal punctuation and spaces on Payload SQL before paginating or deleting', async () => {
  const { startSite } = await import('../payload/site.js')
  const site = await startSite('serial')
  try {
    const adapter = payloadAdapter({ payloadClient: site.payload })({ advanced: { database: { generateId: 'serial' } } })
    const names = ['A %_, B', 'a %_, b', 'A 00, B', 'A', 'B', 'z A %_, B']
    for (const [i, name] of names.entries()) {
      await site.payload.create({ collection: 'users', data: { email: i + '@example.test', name }, overrideAccess: true })
    }
    const query = { model: 'user', where: [{ field: 'name', operator: 'starts_with' as const, mode: 'insensitive' as const, value: 'a %_, b' }] }
    expect(await adapter.count(query)).toBe(2)
    const rows = await adapter.findMany({ ...query, sortBy: { field: 'id', direction: 'asc' }, offset: 1, limit: 1 })
    expect(rows).toMatchObject([{ name: names[1] }])
    expect(await adapter.deleteMany(query)).toBe(2)
    expect((await site.payload.find({ collection: 'users', sort: 'id', overrideAccess: true })).docs.map(row => row.name)).toEqual(names.slice(2))
  } finally {
    await site.payload.destroy()
  }
})
