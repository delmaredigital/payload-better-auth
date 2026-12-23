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
import type { getAuthTables } from 'better-auth/db'
import { hasCollectionOrFieldHooks, payloadTableName } from './atomic-postgres.js'

type AuthTables = ReturnType<typeof getAuthTables>
type ID = string | number

/** A collection whose documents belong to one user, and the field that says which. */
export type UserRecords = { collection: string; field: string }

/** Invitations belong to their organization, though they require the user who sent them. */
type Invitations = {
  collection: string
  inviter: string
  organization: string
  members: { collection: string; user: string; organization: string }
}

export type DeleteUserOptions = {
  records: UserRecords[]
  invitations?: Invitations
  apiKeys?: { collection: string; organizations?: string; organizationConfigs?: string[] }
}

/** Records without which an optional user makes no sense: a deleted user's tokens must not live on. */
const DELETE_THOUGH_OPTIONAL = ['oauthAccessToken', 'oauthConsent']

export function userRecords(
  tables: AuthTables,
  slugOf: (modelName: string) => string
): Pick<DeleteUserOptions, 'records' | 'invitations'> {
  const slug = (modelKey: string) => slugOf(tables[modelKey].modelName ?? modelKey)
  const relation = (modelKey: string, fieldKey: string) =>
    (tables[modelKey].fields[fieldKey]?.fieldName ?? fieldKey).replace(/(_id|Id)$/, '')

  const records = Object.entries(tables).flatMap(([modelKey, table]) =>
    Object.entries(table.fields).flatMap(([fieldKey, { references, required }]) => {
      const pointsAtUser = references && [tables.user?.modelName, 'user'].includes(references.model) &&
        (!references.field || references.field === 'id')
      if (!pointsAtUser || !(required || DELETE_THOUGH_OPTIONAL.includes(modelKey))) return []
      return modelKey === 'invitation' ? [] : [{ collection: slug(modelKey), field: relation(modelKey, fieldKey) }]
    }))

  return {
    records,
    ...(tables.invitation && tables.member && {
      invitations: {
        collection: slug('invitation'),
        inviter: relation('invitation', 'inviterId'),
        organization: relation('invitation', 'organizationId'),
        members: {
          collection: slug('member'), user: relation('member', 'userId'), organization: relation('member', 'organizationId'),
        },
      },
    }),
  }
}

/** Shown to whoever tried: they were allowed to delete this user. */
const refusal = (message: string) => new APIError(message, 409, undefined, true)

// ─────────────────────────────────────────────────────────────────────────────
// What goes along
// ─────────────────────────────────────────────────────────────────────────────

/** One change that deleting users takes: remove documents, or hand them to someone else. */
type Change = {
  collection: string
  /** Documents where this field is one of the values. */
  field: string
  values: ID[]
  /** Not those that name one of these api-key configurations. */
  exceptConfigs?: string[]
  handTo?: ID
  /** The field that points at the user, when that isn't `field`. */
  pointer?: string
}

const fieldExists = (payload: BasePayload, slug: string, field: string) =>
  payload.collections[slug as CollectionSlug]?.config.flattenedFields.some(({ name }) => name === field)

async function changesFor(req: PayloadRequest, users: ID[], { records, invitations, apiKeys }: DeleteUserOptions): Promise<Change[]> {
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
  if (invitations && fieldExists(payload, invitations.collection, invitations.inviter)) {
    changes.push(...await invitationChanges(req, users, invitations))
  }
  return changes
}

/**
 * An API key names its owner in a plain `referenceId`, a user or an organization depending
 * on the api-key configuration that made it, and the row doesn't say which. With serial
 * ids a user and an organization can share one, so ask instead of deleting a stranger's keys.
 */
async function refuseSharedKeys(
  req: PayloadRequest,
  id: ID,
  { collection, organizations, organizationConfigs }: NonNullable<DeleteUserOptions['apiKeys']>
): Promise<void> {
  const { payload } = req
  if (organizationConfigs || !organizations || !payload.collections[organizations as CollectionSlug]) return
  const count = async (slug: string, where: Where) =>
    (await payload.count({ collection: slug as CollectionSlug, where, overrideAccess: true, req })).totalDocs
  if ((await count(organizations, { id: { equals: id } })) > 0 && (await count(collection, { referenceId: { equals: String(id) } })) > 0) {
    throw refusal(
      `[payload-better-auth] User ${id} was not deleted: the API keys of ${id} may belong to the user or to the ` +
      'organization with the same id. Set `organizationApiKeyConfigs` on betterAuthCollections(): the `configId`s of your ' +
      "api-key configurations with `references: 'organization'`, or [] when you have none."
    )
  }
}

/** Hand invitations to someone who stays in the organization: an owner, an admin, or anyone. With nobody left, they go. */
async function invitationChanges(
  req: PayloadRequest,
  users: ID[],
  { collection, inviter, organization, members }: Invitations
): Promise<Change[]> {
  const { payload } = req
  const { docs } = await payload.find({
    collection: collection as CollectionSlug, where: { [inviter]: { in: users } }, pagination: false, depth: 0, overrideAccess: true, req,
  })
  const byOrganization = new Map<ID, ID[]>()
  for (const doc of docs as unknown as Array<Record<string, ID>>) {
    byOrganization.set(doc[organization], [...(byOrganization.get(doc[organization]) ?? []), doc.id])
  }

  const changes: Change[] = []
  for (const [id, values] of byOrganization) {
    let user: ID | undefined
    for (const role of ['owner', 'admin', undefined]) {
      const { docs: [member] } = await payload.find({
        collection: members.collection as CollectionSlug,
        where: {
          and: [
            { [members.organization]: { equals: id } },
            { [members.user]: { not_in: users } },
            ...(role ? [{ role: { contains: role } }] : []),
          ],
        },
        sort: 'createdAt', limit: 1, depth: 0, overrideAccess: true, req,
      })
      user = (member as unknown as Record<string, ID> | undefined)?.[members.user]
      if (user !== undefined) break
    }
    changes.push({ collection, field: 'id', pointer: inviter, values, ...(user !== undefined && { handTo: user }) })
  }
  return changes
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
  select: any; delete: any; update: any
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
  const cleared = new Set(changes.map(({ collection, field, pointer = field }) => tableOf(payload, collection)?.[pointer]))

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
  const { errors } = change.handTo !== undefined
    ? await payload.update({ collection, where, data: { [change.pointer!]: change.handTo } as never, overrideAccess: true, depth: 0, req })
    : await payload.delete({ collection, where, overrideAccess: true, depth: 0, req })
  if (errors.length > 0) {
    throw refusal(`[payload-better-auth] The user was not deleted: could not ${change.handTo !== undefined ? 'update' : 'delete'} their ${change.collection}: ${errors[0].message}`)
  }
}

function statementFor(payload: BasePayload, connection: Connection, { collection, field, values, exceptConfigs = [], handTo, pointer }: Change): Statement {
  const table = tableOf(payload, collection)!
  const where = exceptConfigs.length > 0
    ? and(inArray(table[field], values), or(isNull(table.configId), notInArray(table.configId, exceptConfigs)))
    : inArray(table[field], values)
  return handTo !== undefined
    ? connection.update(table).set({ [pointer!]: handTo }).where(where)
    : connection.delete(table).where(where)
}

const turns = new WeakMap<object, Promise<unknown>>()
const held = new AsyncLocalStorage<Connection[]>()

/**
 * Payload deletes several users at once on one connection. One after the other, savepoints
 * don't get mixed up, and nobody is handed something of a user who is about to go.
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
    internalAdapter.deleteUser = (...args) => deleting.run(true, () => deleteUser(...args))
  }, () => {})
}

/** Is Better Auth deleting a user, whose sessions and accounts will go with the user? */
export function userTakesRecords(): boolean {
  return deleting.getStore() === true
}
