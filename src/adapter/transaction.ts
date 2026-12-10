import { AsyncLocalStorage } from 'node:async_hooks'
import type { PostgresAdapter as PayloadPostgresAdapter } from '@payloadcms/db-postgres'
import type { BaseDatabaseAdapter } from 'payload'

/** Payload may route a missing session to the pool. SQL must fail closed. */
type PostgresConnection = PayloadPostgresAdapter['sessions'][string]['db']

export function postgresTransaction(db: BaseDatabaseAdapter, id: string | number): PostgresConnection {
  const { sessions } = db as unknown as PayloadPostgresAdapter
  if (!sessions) throw new Error('[payload-adapter] Postgres transaction registry is unavailable')
  const connection = sessions[id]?.db
  if (!connection) throw new Error('[payload-adapter] Payload rolled back the transaction or the Postgres transaction connection is unavailable')
  return connection
}

type OperationQueue = { transaction?: PayloadTransaction; tail?: Promise<void> }
const currentOperation = new AsyncLocalStorage<OperationQueue>()

/**
 * Payload can roll back an entire transaction inside a failing Local API call.
 * Serialize calls on its connection so a sibling in Promise.all cannot keep
 * writing after that rollback. A hook calling back into the same adapter joins
 * its parent's operation and can await its own reads/writes.
 */
export class PayloadTransaction {
  private readonly root: OperationQueue = { transaction: this }
  private failure?: { error: unknown }
  private closed = false

  constructor(private readonly db: BaseDatabaseAdapter, readonly transactionID: string | number) {}

  assertSession() {
    if (this.db.name === 'postgres') {
      postgresTransaction(this.db, this.transactionID)
      return
    }
    if (this.db.sessions && !this.db.sessions[this.transactionID]) {
      throw new Error('[payload-adapter] Payload rolled back the transaction or its session is unavailable')
    }
  }

  abort(error: unknown) {
    this.failure ??= { error }
  }

  private assertActive() {
    if (this.failure) throw this.failure.error
    if (this.closed) throw new Error('[payload-adapter] Payload transaction is closed')
  }

  local<T>(operation: (req: { transactionID: string | number }) => Promise<T>): Promise<T> {
    return this.run(async () => {
      const request = { transactionID: this.transactionID }
      // A hook may catch a nested Local API failure and continue. If Payload
      // removed the ID, or a sibling request already aborted this scope, even
      // the enclosing operation must fail before it can use the pool.
      const readTransactionID = () => {
        if (this.failure) throw this.failure.error
        if (request.transactionID !== this.transactionID) {
          throw new Error('[payload-adapter] Payload rolled back the transaction')
        }
        this.assertSession()
        return request.transactionID
      }
      const req = new Proxy(request, {
        get: (target, key, receiver) => key === 'transactionID'
          ? readTransactionID()
          : Reflect.get(target, key, receiver),
      })
      const result = await operation(req)
      readTransactionID()
      return result
    })
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    const parent = currentOperation.getStore()
    const queue = parent?.transaction === this ? parent : this.root
    const execute = async () => {
      this.assertActive()
      const children: OperationQueue = { transaction: this }
      try {
        this.assertSession()
        return await currentOperation.run(children, operation)
      } catch (error) {
        this.abort(error)
        throw error
      } finally {
        await children.tail
        delete children.transaction
      }
    }
    const result = (queue.tail ?? Promise.resolve()).then(execute)
    // Callers receive the original rejection. The queue always drains, even if
    // Promise.all already rejected while other operations were waiting.
    queue.tail = result.then(() => {}, () => {})
    return result
  }

  async beforeCommit() {
    this.closed = true
    await this.root.tail
    if (this.failure) throw this.failure.error
    this.assertSession()
  }

  async beforeRollback(error: unknown) {
    this.abort(error)
    await this.root.tail
  }
}

export async function withPayloadTransaction<T>(
  db: BaseDatabaseAdapter, id: string | number, work: (scope: PayloadTransaction) => Promise<T>,
): Promise<T> {
  const scope = new PayloadTransaction(db, id)
  try {
    scope.assertSession()
    const result = await work(scope)
    await scope.beforeCommit()
    await db.commitTransaction(id)
    return result
  } catch (error) {
    await scope.beforeRollback(error)
    try {
      await db.rollbackTransaction(id)
    } catch (rollbackError) {
      console.error('[payload-adapter] rollback failed:', rollbackError)
    }
    throw error
  }
}
