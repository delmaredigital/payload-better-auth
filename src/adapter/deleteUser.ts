/**
 * Deleting a user with everything that belongs to them.
 *
 * Their sessions, accounts, passkeys, second factor and memberships require a user, so
 * the database refuses to delete one who still has any. Better Auth removes sessions
 * and accounts itself, before the user, and leaves the rest to the database schema.
 * Payload's schemas have no cascade, so this does it, in one place for every way a user
 * can be deleted: Better Auth's endpoints, Payload's API and the admin panel.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { eq, is } from 'drizzle-orm'
import { APIError } from 'payload'
import { getTableConfig as postgresTable, PgTable } from 'drizzle-orm/pg-core'
import { getTableConfig as sqliteTable, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { BasePayload, CollectionBeforeDeleteHook, CollectionSlug, PayloadRequest, Where } from 'payload'
import type { getAuthTables } from 'better-auth/db'
import { payloadTableName } from './atomic-postgres.js'

type AuthTables = ReturnType<typeof getAuthTables>

/** A collection whose documents belong to one user, and the field that says which. */
export type UserRecords = { collection: string; field: string }

/** Records without which an optional user makes no sense: a deleted user's tokens must not live on. */
const DELETE_THOUGH_OPTIONAL = ['oauthAccessToken', 'oauthConsent']

export function userRecords(tables: AuthTables, slugOf: (modelName: string) => string): UserRecords[] {
  return Object.entries(tables).flatMap(([modelKey, table]) =>
    Object.entries(table.fields).flatMap(([fieldKey, field]) => {
      const { references } = field
      const pointsAtUser = references && [tables.user?.modelName, 'user'].includes(references.model) &&
        (!references.field || references.field === 'id')
      if (!pointsAtUser || !(field.required || DELETE_THOUGH_OPTIONAL.includes(modelKey))) return []
      return [{
        collection: slugOf(table.modelName ?? modelKey),
        field: (field.fieldName ?? fieldKey).replace(/(_id|Id)$/, ''),
      }]
    }))
}

export type DeleteUserOptions = {
  records: UserRecords[]
  apiKeys?: { collection: string; organizations?: string; organizationConfigs?: string[] }
}

/** Shown to whoever tried: they were allowed to delete this user. */
const refusal = (message: string) => new APIError(message, 409, undefined, true)

const ourHooks = new WeakSet<CollectionBeforeDeleteHook>()

/** The `beforeDelete` hook of the users collection. Payload has checked access to the user by then. */
export function deleteUserRecords({ records, apiKeys }: DeleteUserOptions): CollectionBeforeDeleteHook {
  const hook: CollectionBeforeDeleteHook = async ({ id, collection, req }) => {
    const { payload } = req
    const has = (slug: string, field: string) =>
      payload.collections[slug as CollectionSlug]?.config.flattenedFields.some(({ name }) => name === field)

    const owned: Array<{ slug: string; where: Where }> = records
      .filter((record) => has(record.collection, record.field))
      .map((record) => ({ slug: record.collection, where: { [record.field]: { equals: id } } }))
    if (apiKeys && has(apiKeys.collection, 'referenceId')) {
      owned.push({ slug: apiKeys.collection, where: await ownApiKeys(req, id, apiKeys) })
    }

    // With a transaction a failure undoes everything. Without one, find out first.
    if (!(await req.transactionID)) await refuseIfReferenced(req, collection.slug, id, owned.map(({ slug }) => slug))

    for (const { slug, where } of owned) {
      // `overrideAccess`: whoever may delete the user deletes what is theirs, though nobody
      // but an admin may touch these collections directly.
      const { errors } = await payload.delete({ collection: slug as CollectionSlug, where, overrideAccess: true, depth: 0, req })
      if (errors.length > 0) {
        throw refusal(`[payload-better-auth] User ${id} was not deleted: could not delete their ${slug}: ${errors[0].message}`)
      }
    }
  }
  ourHooks.add(hook)
  return hook
}

/**
 * An API key names its owner in a plain `referenceId`, a user or an organization depending
 * on the api-key configuration that made it, and the row doesn't say which. With serial
 * ids a user and an organization can share one, so ask instead of deleting a stranger's keys.
 */
async function ownApiKeys(
  req: PayloadRequest,
  id: string | number,
  { collection, organizations, organizationConfigs }: NonNullable<DeleteUserOptions['apiKeys']>
): Promise<Where> {
  const where: Where = { referenceId: { equals: String(id) } }
  if (organizationConfigs) {
    return organizationConfigs.length > 0 ? { and: [where, { configId: { not_in: organizationConfigs } }] } : where
  }
  const { payload } = req
  if (!organizations || !payload.collections[organizations as CollectionSlug]) return where
  const count = async (slug: string, where: Where) =>
    (await payload.count({ collection: slug as CollectionSlug, where, overrideAccess: true, req })).totalDocs
  if ((await count(organizations, { id: { equals: id } })) > 0 && (await count(collection, where)) > 0) {
    throw refusal(
      `[payload-better-auth] User ${id} was not deleted: the API keys of ${id} may belong to the user or to the ` +
      'organization with the same id. Set `organizationApiKeyConfigs` on betterAuthCollections(): the `configId`s of your ' +
      "api-key configurations with `references: 'organization'`, or [] when you have none."
    )
  }
  return where
}

type Column = { name: string; notNull: boolean }
type ForeignKey = { onDelete?: string; reference: () => { columns: Column[]; foreignTable: object } }

/**
 * Does another table require this user? Then the database is going to refuse, and what we
 * delete before asking would be gone for nothing.
 */
async function refuseIfReferenced(req: PayloadRequest, usersSlug: string, id: string | number, owned: string[]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = req.payload.db as any
  const tables = db.tables as Record<string, object> | undefined
  if (!tables || !db.drizzle) return
  const tableOf = (slug: string): object | undefined => {
    const name = payloadTableName(slug)
    const dbName = req.payload.collections[slug as CollectionSlug]?.config.dbName
    return tables[db.tableNameMap?.get(name) ?? (typeof dbName === 'string' ? dbName : name)]
  }
  const users = tableOf(usersSlug)
  const cleared = new Set(owned.map(tableOf))
  if (!users) return

  for (const table of Object.values(tables)) {
    if (cleared.has(table)) continue
    const config = is(table, SQLiteTable) ? sqliteTable(table) : is(table, PgTable) ? postgresTable(table) : undefined
    for (const key of (config?.foreignKeys ?? []) as unknown as ForeignKey[]) {
      const { columns: [column], foreignTable } = key.reference()
      const refuses = key.onDelete === 'set null' ? column?.notNull : key.onDelete !== 'cascade' && key.onDelete !== 'set default'
      if (!column || foreignTable !== users || !refuses) continue
      const rows = await db.drizzle.select({ id: column }).from(table).where(eq(column as never, id)).limit(1)
      if (rows.length > 0) {
        throw refusal(
          `[payload-better-auth] User ${id} was not deleted: "${config!.name}" still has records with a required "${column.name}" ` +
          'that points at them. Delete or reassign those first, for example in a `beforeDelete` hook on your users collection.'
        )
      }
    }
  }
}

const deleting = new AsyncLocalStorage<true>()

/**
 * Better Auth deletes a user's sessions and accounts first. Without a transaction they
 * would be gone even when the user can't be deleted, so within `deleteUser` the adapter
 * leaves them to the hook above, which deletes them together with everything else.
 */
export function leaveRecordsToHook(payload: BasePayload, auth: unknown): void {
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

/** Is Better Auth deleting a user, whose sessions and accounts the hook will take along? */
export function hookTakesRecords(): boolean {
  return deleting.getStore() === true
}
