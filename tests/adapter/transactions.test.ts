import { betterAuth, type DBTransactionAdapter } from 'better-auth'
import { describe, expect, it, vi } from 'vitest'
import { payloadAdapter } from '../../src/adapter/index.js'
import { createMockPayload } from './mocks.js'

function setup(transaction?: boolean) {
  const payload = createMockPayload()
  const db = {
    find: payload.db.find,
    beginTransaction: vi.fn<() => Promise<string | null>>().mockResolvedValue('tx-1'),
    commitTransaction: vi.fn().mockResolvedValue(undefined),
    rollbackTransaction: vi.fn().mockResolvedValue(undefined),
  }
  Object.assign(payload, { db })
  const adapter = payloadAdapter({ payloadClient: payload, adapterConfig: { transaction } })({
    advanced: { database: { generateId: 'uuid' } },
    session: { additionalFields: { count: { type: 'number' } } },
  })
  return { adapter, payload, db }
}

describe('Payload transactions', () => {
  it('scopes every Local API operation and commits the callback result once', async () => {
    const { adapter, db, payload } = setup()
    const model = 'session'
    const data = { token: 'first', userId: '1', count: 0, expiresAt: new Date() }
    const token = [{ field: 'token', value: 'first' }]
    const result = await adapter.transaction(async tx => {
      const row = await tx.create<{ id: string }>({ model, data })
      const where = [{ field: 'id', value: row.id }]
      await tx.findOne({ model, where })
      await tx.findOne({ model, where: token })
      await tx.findMany({ model })
      await tx.findMany({ model, where: [{ ...token[0], operator: 'starts_with' }] })
      await tx.findMany({ model, offset: 1, limit: 2 })
      await tx.count({ model, where })
      await tx.update({ model, where, update: { count: 1 } })
      await tx.updateMany({ model, where: token, update: { count: 2 } })
      expect(await tx.incrementOne({ model, where, increment: { count: 1 } })).toMatchObject({ count: 3 })
      expect(await tx.consumeOne({ model, where: token })).toMatchObject({ id: row.id })
      await tx.delete({ model, where })
      await tx.deleteMany({ model, where: token })
      expect(db.commitTransaction).not.toHaveBeenCalled()
      return row.id
    })
    expect(result).toBe('1')
    expect(payload.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { equals: result } } }))
    expect(payload.delete).toHaveBeenCalledWith(expect.objectContaining({ id: result }))
    for (const method of ['create', 'find', 'findByID', 'count', 'update', 'delete'] as const) {
      const calls = vi.mocked(payload[method]).mock.calls
      expect(calls.length, method).toBeGreaterThan(0)
      for (const [args] of calls) expect(args.req, method).toEqual({ transactionID: 'tx-1' })
    }
    expect(db.beginTransaction).toHaveBeenCalledTimes(1)
    expect(db.commitTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
    expect(db.rollbackTransaction).not.toHaveBeenCalled()
    await adapter.count({ model })
    expect(vi.mocked(payload.count).mock.lastCall?.[0].req).toBeUndefined()
  })

  it('passes the original callback error through rollback, even if cleanup also fails', async () => {
    const { adapter, db } = setup()
    db.rollbackTransaction.mockRejectedValue(new Error('rollback failed'))
    const error = new Error('write failed')
    await expect(adapter.transaction(async () => { throw error })).rejects.toBe(error)
    expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
    expect(db.commitTransaction).not.toHaveBeenCalled()
  })

  it('keeps a queued sibling from writing after a Local API error aborts the transaction', async () => {
    const { adapter, db, payload } = setup()
    const failure = new Error('hook rejected the write')
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(payload.create).mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      throw failure
    })
    await expect(adapter.transaction(async tx => {
      const data = { name: 'User', email: 'user@example.test' }
      const first = tx.create({ model: 'user', data })
      await started.promise
      const second = tx.create({ model: 'user', data })
      release.resolve()
      return Promise.all([first, second])
    })).rejects.toBe(failure)
    expect(payload.create).toHaveBeenCalledTimes(1)
    expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
  })

  it('allows a Payload hook to await work on the same scoped adapter', async () => {
    const { adapter, payload } = setup()
    let scoped: DBTransactionAdapter
    vi.mocked(payload.count).mockImplementationOnce(async () => {
      const docs = await scoped.findMany({ model: 'user' })
      return { totalDocs: docs.length }
    })
    expect(await adapter.transaction(async tx => {
      scoped = tx
      return tx.count({ model: 'user' })
    })).toBe(0)
    expect(vi.mocked(payload.find).mock.lastCall?.[0].req).toEqual({ transactionID: 'tx-1' })
  })

  it('runs queued after-hooks for persisted writes when a store without transactions fails later', async () => {
    const { payload, db } = setup()
    db.beginTransaction.mockResolvedValue(null)
    const afterCreate = vi.fn()
    const auth = betterAuth({
      baseURL: 'http://localhost:3000',
      secret: 'nontransactional-after-hook-test-secret',
      database: payloadAdapter({ payloadClient: payload }),
      advanced: { database: { generateId: 'uuid' } },
      emailAndPassword: { enabled: true },
      databaseHooks: {
        user: { create: { after: afterCreate } },
        account: { create: { before: async () => { throw new Error('account failed') } } },
      },
    })
    await expect(auth.api.signUpEmail({ body: {
      name: 'User', email: 'hooks@example.test', password: 'test-password-123',
    } })).rejects.toThrow('account failed')
    expect(afterCreate).toHaveBeenCalledTimes(1)
    expect(db.rollbackTransaction).not.toHaveBeenCalled()
  })

  it('flushes only the retained Better Auth after-hook while a real transaction rolls back', async () => {
    const { payload, db } = setup()
    const realQueued = Promise.withResolvers<void>()
    const fallbackQueued = Promise.withResolvers<void>()
    const releaseReal = Promise.withResolvers<void>()
    const releaseFallback = Promise.withResolvers<void>()
    db.beginTransaction.mockResolvedValueOnce('real').mockResolvedValueOnce(null)
    const afterCreate = vi.fn()
    const auth = betterAuth({
      baseURL: 'http://localhost:3000',
      secret: 'racing-after-hook-test-secret-at-least-32-characters',
      database: payloadAdapter({ payloadClient: payload }),
      advanced: { database: { generateId: 'uuid' } },
      emailAndPassword: { enabled: true },
      databaseHooks: {
        user: { create: { after: afterCreate } },
        account: { create: { before: async () => {
          if (db.beginTransaction.mock.calls.length === 1) {
            realQueued.resolve()
            await releaseReal.promise
          } else {
            fallbackQueued.resolve()
            await releaseFallback.promise
          }
          throw new Error('account failed')
        } } },
      },
    })
    const signup = (name: string) => expect(auth.api.signUpEmail({ body: {
      name, email: `${name}@example.test`, password: 'test-password-123',
    } })).rejects.toThrow('account failed')
    const real = signup('rolled-back')
    await realQueued.promise
    const fallback = signup('retained')
    await fallbackQueued.promise
    releaseReal.resolve()
    try {
      await real
      expect(afterCreate).not.toHaveBeenCalled()
    } finally {
      releaseFallback.resolve()
      await fallback
    }
    expect(afterCreate.mock.calls.map(([user]) => user.name)).toEqual(['retained'])
    expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('real')
  })

  it('retries begin after null and reports fallback only on the invoking adapter', async () => {
    const { adapter, db } = setup()
    const other = setup().adapter
    db.beginTransaction.mockResolvedValueOnce(null)
    await adapter.transaction(async tx => {
      expect(tx).toBe(adapter)
      expect(adapter.options?.adapterConfig.transaction).toBe(false)
      expect(typeof other.options?.adapterConfig.transaction).toBe('function')
    })
    await adapter.transaction(async tx => {
      expect(tx).not.toBe(adapter)
      expect(typeof adapter.options?.adapterConfig.transaction).toBe('function')
    })
    expect(db.beginTransaction).toHaveBeenCalledTimes(2)
    expect(db.commitTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
  })

  it.each([false, true])('joins a nested root call and closes its adapter (rollback=%s)', async rollback => {
    const { adapter, db, payload } = setup()
    let escaped!: DBTransactionAdapter
    const work = adapter.transaction(async outer => {
      await adapter.transaction(async inner => {
        expect(inner).toBe(outer)
        escaped = inner
        await inner.count({ model: 'user' })
      })
      if (rollback) throw new Error('outer failed')
    })
    if (rollback) await expect(work).rejects.toThrow('outer failed')
    else await work
    expect(db.beginTransaction).toHaveBeenCalledTimes(1)
    expect(db.commitTransaction).toHaveBeenCalledTimes(rollback ? 0 : 1)
    expect(db.rollbackTransaction).toHaveBeenCalledTimes(rollback ? 1 : 0)
    await expect(escaped.create({ model: 'user', data: { name: 'escaped' } })).rejects.toThrow(rollback ? 'outer failed' : 'closed')
    expect(payload.create).not.toHaveBeenCalled()
  })

  it.each(['postgres', 'sqlite'])('guards the enclosing req after rollback through a copy (%s)', async name => {
    const { adapter, db, payload } = setup()
    const sessions: Record<string, { db: object }> = { 'tx-1': { db: {} } }
    Object.assign(db, { name, sessions })
    const poolWrite = vi.fn()
    vi.mocked(payload.create).mockImplementationOnce(async ({ req }) => {
      const nested = { ...req }
      delete sessions[String(nested.transactionID)]
      delete nested.transactionID
      // Payload would select the pool here if the accessor returned a stale ID.
      if (!sessions[String(req!.transactionID)]) poolWrite()
      return { id: 'escaped' }
    })
    await expect(adapter.transaction(tx => tx.create({ model: 'user', data: {} }))).rejects.toThrow('rolled back')
    expect(poolWrite).not.toHaveBeenCalled()
    expect(db.commitTransaction).not.toHaveBeenCalled()
  })

  it('requires a Postgres registry from begin through commit, even for an empty callback', async () => {
    const { adapter, db } = setup()
    Object.assign(db, { name: 'postgres' })
    const work = vi.fn()
    await expect(adapter.transaction(work)).rejects.toThrow('registry')
    expect(work).not.toHaveBeenCalled()
    const sessions = { 'tx-1': { db: {} } }
    Object.assign(db, { sessions })
    await expect(adapter.transaction(async () => { Reflect.deleteProperty(sessions, 'tx-1') })).rejects.toThrow('rolled back')
    expect(db.commitTransaction).not.toHaveBeenCalled()
    expect(db.rollbackTransaction).toHaveBeenCalledTimes(2)
  })

  it('rolls back and preserves a commit failure', async () => {
    const { adapter, db } = setup()
    const error = new Error('commit failed')
    db.commitTransaction.mockRejectedValue(error)
    await expect(adapter.transaction(async () => 1)).rejects.toBe(error)
    expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
  })

  it('does not commit partial success reported by a bulk Local API write', async () => {
    const { adapter, db, payload } = setup()
    vi.mocked(payload.update).mockResolvedValue({ docs: [], errors: [{ id: '1', isPublic: false, message: 'hook failed' }] })
    await expect(adapter.transaction(tx => tx.updateMany({
      model: 'session', where: [], update: { count: 1 },
    }))).rejects.toThrow('hook failed')
    expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
    expect(db.commitTransaction).not.toHaveBeenCalled()
  })

  it.each([
    { transaction: false, begins: 0 },
    { transaction: undefined, begins: 1 },
  ])('runs without a transaction on an unsupported store (transaction=$transaction)', async ({ transaction, begins }) => {
    const { adapter, db, payload } = setup(transaction)
    db.beginTransaction.mockResolvedValue(null)
    if (transaction === false) expect(adapter.options?.adapterConfig.transaction).toBe(false)
    expect(await adapter.transaction(async tx => {
      expect(tx).toBe(adapter)
      return tx.count({ model: 'session' })
    })).toBe(0)
    expect(vi.mocked(payload.count).mock.lastCall?.[0].req).toBeUndefined()
    expect(db.beginTransaction).toHaveBeenCalledTimes(begins)
    expect(db.commitTransaction).not.toHaveBeenCalled()
    expect(db.rollbackTransaction).not.toHaveBeenCalled()
  })
})

it('normalizes a Payload commit error after rolling back, retaining its cause', async () => {
  const { APIError } = await import('payload')
  const { adapter, db } = setup()
  const error = new APIError('database detail', 503)
  db.commitTransaction.mockRejectedValueOnce(error)
  await expect(adapter.transaction(async () => 1)).rejects.toMatchObject({ name: 'Error', cause: error })
  expect(db.rollbackTransaction).toHaveBeenCalledExactlyOnceWith('tx-1')
})
