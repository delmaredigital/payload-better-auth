/**
 * Deleting a user with everything that belongs to them, or not at all.
 *
 * Their sessions, accounts, passkeys, second factor and memberships require a user, so
 * the database refuses to delete one who still has any. Better Auth removes sessions
 * and accounts itself, before the user, and leaves the rest to the database schema.
 * Payload's schemas have no cascade, so this does it, in one place for every way a user
 * can be deleted: Better Auth's endpoints, Payload's API and the admin panel.
 *
 * Anything may still refuse until Payload asks the database to delete the user: another
 * hook, a lock, a document that needs them. In a bulk request Payload then goes on with
 * the next user and commits. So nothing is deleted before that call, and the call deletes
 * the user and their records in one step.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, is, isNull, notInArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { APIError, isolateObjectProperty } from 'payload'
import { getTableConfig as postgresTable, PgTable } from 'drizzle-orm/pg-core'
import { getTableConfig as sqliteTable, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type {
  BaseDatabaseAdapter, BasePayload, CollectionBeforeDeleteHook, CollectionSlug, Config, PayloadRequest, Where,
} from 'payload'
import { APIError as BetterAuthError } from 'better-auth/api'
import type { getAuthTables } from 'better-auth/db'
import type { PayloadWithAuth } from '../types/betterAuth.js'
import { belongToOrganizations } from '../utils/keyOwner.js'
import { hasCollectionOrFieldHooks, payloadTableName } from './atomic-postgres.js'

type AuthTables = ReturnType<typeof getAuthTables>
type ID = string | number

/** A collection whose documents belong to one user, and the field that says which. */
export type UserRecords = { collection: string; field: string }

export type DeleteUserOptions = {
  records: UserRecords[]
  apiKeys?: { collection: string; organizations?: string; organizationConfigs?: string[] }
}

/** Records without which an optional user makes no sense: a deleted user's tokens must not live on. */
const DELETE_THOUGH_OPTIONAL = ['oauthAccessToken', 'oauthConsent']

/**
 * Invitations they sent are among these. An invitation can't be left without a sender, and
 * is not handed to someone else either: it would show that person's name and address.
 */
export function userRecords(tables: AuthTables, slugOf: (modelName: string) => string): UserRecords[] {
  return Object.entries(tables).flatMap(([modelKey, table]) =>
    Object.entries(table.fields).flatMap(([fieldKey, { fieldName = fieldKey, references, required }]) => {
      const pointsAtUser = references && [tables.user?.modelName, 'user'].includes(references.model) &&
        (!references.field || references.field === 'id')
      if (!pointsAtUser || !(required || DELETE_THOUGH_OPTIONAL.includes(modelKey))) return []
      return [{ collection: slugOf(table.modelName ?? modelKey), field: fieldName.replace(/(_id|Id)$/, '') }]
    }))
}

/** Shown to whoever tried: they were allowed to delete this user. */
const refusal = (message: string) => new APIError(message, 409, undefined, true)

// ─────────────────────────────────────────────────────────────────────────────
// What goes along
// ─────────────────────────────────────────────────────────────────────────────

/** Documents that go with the users. */
type Change = {
  collection: string
  /** Documents where this field is one of the values. */
  field: string
  values: ID[]
  /** Not those that name one of these api-key configurations. */
  exceptConfigs?: string[]
}

const fieldExists = (payload: BasePayload, slug: string, field: string) =>
  payload.collections[slug as CollectionSlug]?.config.flattenedFields.some(({ name }) => name === field)

async function changesFor(req: PayloadRequest, users: ID[], { records, apiKeys }: DeleteUserOptions): Promise<Change[]> {
  const { payload } = req
  const changes: Change[] = records
    .filter(({ collection, field }) => fieldExists(payload, collection, field))
    .map(({ collection, field }) => ({ collection, field, values: users }))

  if (apiKeys && fieldExists(payload, apiKeys.collection, 'referenceId')) {
    for (const user of users) await refuseSharedKeys(req, user, apiKeys)
    changes.push({
      collection: apiKeys.collection, field: 'referenceId', values: users.map(String), exceptConfigs: apiKeys.organizationConfigs,
    })
  }
  return changes
}

/**
 * An API key names its owner in a plain `referenceId`, a user or an organization depending
 * on the api-key configuration that made it. With serial ids both can have the same one.
 * When keys with this id come from a configuration for organizations, ask instead of
 * deciding whose they are.
 */
async function refuseSharedKeys(
  req: PayloadRequest,
  id: ID,
  { collection, organizations, organizationConfigs }: NonNullable<DeleteUserOptions['apiKeys']>
): Promise<void> {
  const { payload } = req
  if (organizationConfigs || !organizations || !payload.collections[organizations as CollectionSlug]) return
  const { totalDocs } = await payload.count({ collection: organizations as CollectionSlug, where: { id: { equals: id } }, overrideAccess: true, req })
  if (totalDocs === 0) return
  const { docs } = await payload.find({
    collection: collection as CollectionSlug, where: { referenceId: { equals: String(id) } }, depth: 0, pagination: false, overrideAccess: true, req,
  })
  const configs = [...new Set((docs as { configId?: string | null }[]).map(({ configId }) => configId || 'default'))]
  // Before Payload has started there is nobody to ask, so any key may be an organization's.
  const { betterAuth } = payload as PayloadWithAuth
  const shared: string[] = []
  for (const config of configs) if (!betterAuth || (await belongToOrganizations(betterAuth, config))) shared.push(config)
  if (shared.length > 0) {
    throw refusal(
      `[payload-better-auth] User ${id} was not deleted: an organization has the same id, and API keys of the configuration ` +
      `${shared.map((config) => `'${config}'`).join(', ')} with that id may be the organization's. Tell betterAuthCollections() ` +
      "which of your api-key configurations have `references: 'organization'`, such as " +
      `\`organizationApiKeyConfigs: [${shared.map((config) => `'${config}'`).join(', ')}]\`, or \`[]\` when none has. ` +
      'Then deleting this user leaves the keys of those configurations alone.'
    )
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Refusing early, with a reason
// ─────────────────────────────────────────────────────────────────────────────

type Column = AnyColumn & { name: string; notNull: boolean }
type Table = Record<string, Column>
type ForeignKey = { onDelete?: string; reference: () => { columns: Column[]; foreignTable: object } }
/** Drizzle's connection, a transaction or not. Postgres has `execute` and SQLite `run`. */
type Connection = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  select: any; delete: any
  execute?: (query: SQL) => Promise<unknown>
  run?: (query: SQL) => Promise<unknown>
}
type Statement = Promise<unknown>
type SQLAdapter = {
  tables?: Record<string, Table>
  tableNameMap?: Map<string, string>
  drizzle: Connection & {
    batch?: (statements: Statement[]) => Promise<unknown>
    transaction: <T>(work: (connection: Connection) => Promise<T>) => Promise<T>
  }
  sessions?: Record<string, { db: Connection; resolve: () => Promise<void>; reject: () => Promise<void> } | undefined>
}
const asSQL = (db: BaseDatabaseAdapter) => db as unknown as SQLAdapter

function tableOf(payload: BasePayload, slug: string): Table | undefined {
  const { tableNameMap, tables } = asSQL(payload.db)
  const name = payloadTableName(slug)
  const dbName = payload.collections[slug as CollectionSlug]?.config.dbName
  return tables?.[tableNameMap?.get(name) ?? (typeof dbName === 'string' ? dbName : name)]
}

/**
 * Does another table require this user? Then the database is going to refuse, with an
 * error that names no table. Find out first, and say which.
 */
async function refuseIfReferenced(req: PayloadRequest, usersSlug: string, id: ID, changes: Change[]): Promise<void> {
  const { payload } = req
  const { drizzle, sessions, tables } = asSQL(payload.db)
  const users = tableOf(payload, usersSlug)
  if (!tables || !drizzle || !users) return
  const transactionID = await req.transactionID
  const connection = (transactionID && sessions?.[transactionID]?.db) || drizzle
  const cleared = new Set(changes.map(({ collection, field }) => tableOf(payload, collection)?.[field]))

  for (const table of Object.values(tables)) {
    const config = is(table, SQLiteTable) ? sqliteTable(table) : is(table, PgTable) ? postgresTable(table) : undefined
    for (const key of (config?.foreignKeys ?? []) as unknown as ForeignKey[]) {
      const { columns: [column], foreignTable } = key.reference()
      const refuses = key.onDelete === 'set null' ? column?.notNull : key.onDelete !== 'cascade' && key.onDelete !== 'set default'
      if (!column || foreignTable !== users || !refuses || cleared.has(column)) continue
      const rows = await connection.select({ id: column }).from(table).where(eq(column, id)).limit(1)
      if (rows.length > 0) {
        throw refusal(
          `[payload-better-auth] User ${id} was not deleted: "${config!.name}" still has records with a required "${column.name}" ` +
          'that points at them. Delete or reassign those first, for example in a `beforeDelete` hook on your users collection.'
        )
      }
    }
  }
}

const ourHooks = new WeakSet<CollectionBeforeDeleteHook>()

/** The `beforeDelete` hook of the users collection. It only looks: other hooks may still refuse. */
export function checkBeforeDelete(options: DeleteUserOptions): CollectionBeforeDeleteHook {
  const hook: CollectionBeforeDeleteHook = async ({ id, collection, req }) => {
    await refuseIfReferenced(req, collection.slug, id, await changesFor(req, [id], options))
  }
  ourHooks.add(hook)
  return hook
}

// ─────────────────────────────────────────────────────────────────────────────
// Deleting
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Make the database delete a user's records with the user, whoever asks it to. Whether the
 * user may be deleted, Payload has settled by then.
 */
export function deleteRecordsWithUsers(db: NonNullable<Config['db']>, usersSlug: string, options: DeleteUserOptions): NonNullable<Config['db']> {
  if (!db.init) return db
  return {
    ...db,
    init: (args) => {
      const adapter = db.init(args)
      const { payload } = args
      const { deleteMany, deleteOne } = adapter

      const withRecords = async <T>(
        { req, where }: { req?: Partial<PayloadRequest>; where: Where },
        limit: number,
        deleteUsers: (req?: Partial<PayloadRequest>) => Promise<T>,
      ): Promise<T | undefined> => {
        const { docs } = await adapter.find<{ id: ID }>({ collection: usersSlug as CollectionSlug, where, req, limit, pagination: false })
        const ids = docs.map(({ id }) => id)
        return ids.length > 0 ? deleteTogether(payload, usersSlug, ids, options, deleteUsers, req) : deleteUsers(req)
      }

      adapter.deleteMany = async (args) => {
        if (args.collection !== usersSlug) return deleteMany.call(adapter, args)
        await withRecords(args, 0, (req) => deleteMany.call(adapter, { ...args, req }))
      }
      adapter.deleteOne = async (args) => {
        if (args.collection !== usersSlug) return deleteOne.call(adapter, args)
        // Read it first: a batch deletes the user before Payload can.
        const user = args.returning === false ? null : await adapter.findOne(args)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return ((await withRecords(args, 1, (req) => deleteOne.call(adapter, { ...args, req }))) ?? user) as any
      }
      return adapter
    },
  }
}

/** Would deleting straight from the table skip something the site or Payload does for this collection? */
function needsPayload(payload: BasePayload, slug: string): boolean {
  const config = payload.collections[slug as CollectionSlug].config
  return Boolean(config.trash || config.versions || config.upload) || hasCollectionOrFieldHooks(config)
}

async function deleteTogether<T>(
  payload: BasePayload,
  usersSlug: string,
  users: ID[],
  options: DeleteUserOptions,
  deleteUsers: (req?: Partial<PayloadRequest>) => Promise<T>,
  outerReq: Partial<PayloadRequest> = {},
): Promise<T | undefined> {
  const { drizzle, sessions, tables } = asSQL(payload.db)
  const req = (outerReq.payload ? outerReq : { payload, ...outerReq }) as PayloadRequest
  const transactionID = await req.transactionID

  // MongoDB doesn't mind records of a user who is gone, so the user goes first: if that
  // fails, nothing has happened.
  if (!tables || !drizzle) {
    const changes = await changesFor(req, users, options)
    const result = await deleteUsers(outerReq)
    for (const change of changes) {
      try {
        await applyWithPayload(req, change)
      } catch (error) {
        // In a transaction this undoes the deletion too.
        if (transactionID) throw error
        console.error(
          `[payload-better-auth] User ${users.join(', ')} was deleted, but not everything in "${change.collection}" that ` +
          'belonged to them. Delete those documents yourself:', error,
        )
      }
    }
    return result
  }

  const session = transactionID ? sessions?.[transactionID] : undefined
  return inTurn(session?.db ?? drizzle, async () => {
    // Postgres with transactions turned off: use one for this.
    if (!session && !drizzle.batch) {
      return drizzle.transaction(async (connection) => {
        const id = randomUUID()
        const settled = async () => {}
        sessions![id] = { db: connection, resolve: settled, reject: settled }
        try {
          const own = isolateObjectProperty(req, 'transactionID')
          own.transactionID = id
          return await deleteTogether(payload, usersSlug, users, options, deleteUsers, own)
        } finally {
          delete sessions![id]
        }
      })
    }

    const changes = await changesFor(req, users, options)
    const throughPayload = changes.filter(({ collection }) => needsPayload(payload, collection))
    const direct = changes.filter((change) => !throughPayload.includes(change))

    if (session) {
      return withSavepoint(session.db, async () => {
        for (const change of throughPayload) await applyWithPayload(req, change)
        if (sessions?.[transactionID!] !== session) throw new Error('[payload-better-auth] Payload rolled back the transaction')
        for (const change of direct) await statementFor(payload, session.db, change)
        return deleteUsers(outerReq)
      })
    }

    // SQLite without transactions, Payload's default: one batch, which the database does
    // whole or not at all. Hooks can't run inside it, so records of a collection that has
    // any go first.
    for (const change of throughPayload) await applyWithPayload(req, change)
    const table = tableOf(payload, usersSlug)!
    await drizzle.batch!([
      ...direct.map((change) => statementFor(payload, drizzle, change)),
      drizzle.delete(table).where(inArray(table.id, users)),
    ])
    return undefined
  })
}

const matching = ({ field, values, exceptConfigs = [] }: Change): Where =>
  exceptConfigs.length > 0 ? { and: [{ [field]: { in: values } }, { configId: { not_in: exceptConfigs } }] } : { [field]: { in: values } }

/** `overrideAccess`: whoever may delete the user deletes what is theirs, though only an administrator may touch these collections. */
async function applyWithPayload(req: PayloadRequest, change: Change): Promise<void> {
  const { payload } = req
  const collection = change.collection as CollectionSlug
  const where = matching(change)
  const { errors } = await payload.delete({ collection, where, overrideAccess: true, depth: 0, req })
  if (errors.length > 0) {
    throw refusal(`[payload-better-auth] The user was not deleted: could not delete their ${change.collection}: ${errors[0].message}`)
  }
}

function statementFor(payload: BasePayload, connection: Connection, { collection, field, values, exceptConfigs = [] }: Change): Statement {
  const table = tableOf(payload, collection)!
  const where = exceptConfigs.length > 0
    ? and(inArray(table[field], values), or(isNull(table.configId), notInArray(table.configId, exceptConfigs)))
    : inArray(table[field], values)
  return connection.delete(table).where(where)
}

const turns = new WeakMap<object, Promise<unknown>>()
const held = new AsyncLocalStorage<Connection[]>()

/**
 * Payload deletes several users at once on one connection. One after the other, savepoints
 * don't get mixed up.
 */
async function inTurn<T>(connection: Connection, work: () => Promise<T>): Promise<T> {
  const holding = held.getStore() ?? []
  // A hook that deletes another user would wait for the turn it is part of.
  if (holding.includes(connection)) return work()
  const turn = (turns.get(connection) ?? Promise.resolve()).then(() => held.run([...holding, connection], work))
  turns.set(connection, turn.catch(() => {}))
  return turn
}

/** Undo this one deletion if it fails, and keep the rest of the transaction: Payload carries on with the next user. */
async function withSavepoint<T>(connection: Connection, work: () => Promise<T>): Promise<T> {
  const execute = (query: SQL) => (connection.execute ? connection.execute(query) : connection.run!(query))
  await execute(sql`savepoint better_auth_delete_user`)
  try {
    const result = await work()
    await execute(sql`release savepoint better_auth_delete_user`)
    return result
  } catch (error) {
    // When the whole transaction is gone already, there is nothing left to undo.
    await execute(sql`rollback to savepoint better_auth_delete_user`).catch(() => {})
    throw error
  }
}

const deleting = new AsyncLocalStorage<true>()

/**
 * Better Auth deletes a user's sessions and accounts first. Without a transaction they
 * would be gone even when the user can't be deleted, so within `deleteUser` the adapter
 * leaves them to the database call above, which deletes them together with everything else.
 */
export function leaveRecordsToUser(payload: BasePayload, auth: unknown): void {
  const { collections = [] } = payload.config
  if (!collections.some(({ hooks }) => hooks?.beforeDelete?.some((hook) => ourHooks.has(hook)))) return
  type Context = { internalAdapter?: { deleteUser?: (...args: unknown[]) => Promise<unknown> } }
  const context = (auth as { $context?: Promise<Context> }).$context
  // A context that can't be made fails the first request that needs it, with its own message.
  void context?.then(({ internalAdapter }) => {
    const deleteUser = internalAdapter?.deleteUser
    if (!deleteUser) return
    internalAdapter.deleteUser = async (...args) => {
      try {
        return await deleting.run(true, () => deleteUser(...args))
      } catch (error) {
        // Better Auth doesn't know Payload's errors, and would answer without the reason.
        if (!(error instanceof APIError) || !error.isPublic) throw error
        throw new BetterAuthError(error.status as 409, { message: error.message })
      }
    }
  }, () => {})
}

/** Is Better Auth deleting a user, whose sessions and accounts will go with the user? */
export function userTakesRecords(): boolean {
  return deleting.getStore() === true
}
