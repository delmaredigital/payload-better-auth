/** MongoDB has no tables, so none of the SQL applies. A stand-in: these tests run without a MongoDB server. */
import type { Config } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteRecordsWithUsers } from '../../src/adapter/deleteUser.js'

function site({ fails, transactionID }: { fails?: 'user' | 'sessions'; transactionID?: string } = {}) {
  const log: string[] = []
  const config = { flattenedFields: [{ name: 'user' }] }
  const payload = {
    collections: { sessions: { config }, accounts: { config } },
    delete: async ({ collection, where }: { collection: string; where: object }) => {
      log.push(`${collection} ${JSON.stringify(where)}`)
      return { errors: fails === collection ? [{ message: 'no' }] : [] }
    },
  }
  const remove = async ({ collection }: { collection: string }) => {
    if (fails === 'user') throw new Error('no')
    log.push(collection)
    return { id: 'a' }
  }
  const adapter = { find: async () => ({ docs: [{ id: 'a' }] }), findOne: async () => ({ id: 'a' }), deleteOne: remove, deleteMany: remove }
  const db = deleteRecordsWithUsers({ init: () => adapter } as unknown as Config['db'], 'users', {
    records: [{ collection: 'sessions', field: 'user' }, { collection: 'accounts', field: 'user' }],
  }).init({ payload: payload as never })
  Object.assign(payload, { db })
  const args = { collection: 'users', where: { id: { equals: 'a' } }, req: { payload, transactionID } } as never
  return { args, db, log }
}

describe('deleting a user on MongoDB', () => {
  afterEach(() => vi.restoreAllMocks())
  const records = ['sessions {"user":{"in":["a"]}}', 'accounts {"user":{"in":["a"]}}']

  it.each(['deleteOne', 'deleteMany'] as const)('%s takes the user first, then their records', async (method) => {
    const { args, db, log } = site()
    await db[method](args)
    expect(log).toEqual(['users', ...records])
  })

  it('touches nothing when the user stays', async () => {
    const { args, db, log } = site({ fails: 'user' })
    await expect(db.deleteOne(args)).rejects.toThrow('no')
    expect(log).toEqual([])
  })

  it('undoes everything in a transaction, and without one says what is left', async () => {
    const inTransaction = site({ fails: 'sessions', transactionID: 't' })
    await expect(inTransaction.db.deleteOne(inTransaction.args)).rejects.toThrow('sessions')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { args, db, log } = site({ fails: 'sessions' })
    await db.deleteOne(args)
    expect(log).toEqual(['users', ...records])
    expect(String(error.mock.calls[0][0])).toContain('"sessions"')
  })

  it('leaves other collections alone', async () => {
    const { args, db, log } = site()
    await db.deleteOne({ ...(args as object), collection: 'pages' } as never)
    expect(log).toEqual(['pages'])
  })
})
