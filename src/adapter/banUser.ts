/**
 * Ending the sessions of someone who gets banned through Payload: in the admin panel, over
 * its APIs, or by a hook of the site. Better Auth does that only for bans of its own.
 *
 * This happens where the database is told to save the ban, so in the same transaction, and
 * without a hook on the users collection that would run among the site's own.
 */
import type { CollectionSlug, Config, PayloadRequest, Where } from 'payload'
import { hasBan } from '../utils/ban.js'

type ID = string | number
type User = { id: ID }
type Update = { collection: string; data?: object; id?: ID; req?: Partial<PayloadRequest>; where?: Where }
type AuthContext = {
  internalAdapter: { deleteUserSessions: (userId: string) => Promise<void> }
  options: { secondaryStorage?: { delete: (key: string) => unknown } }
}

export type BanOptions = {
  usersSlug: string
  fields: Parameters<typeof hasBan>[1]
  /**
   * Where sessions are, and the fields that name their token, whose they are and which
   * administrator took them over. `undefined` when they are only in a `secondaryStorage`.
   */
  sessions?: { collection: string; token: string; user: string; impersonatedBy?: string }
}

export function endSessionsWithBan(db: NonNullable<Config['db']>, { usersSlug, fields, sessions }: BanOptions): NonNullable<Config['db']> {
  if (!db.init) return db
  return {
    ...db,
    init: (args) => {
      const adapter = db.init(args)
      const { payload } = args
      const findUsers = async (where: Where | undefined, req: Update['req']) =>
        (await adapter.find<User>({ collection: usersSlug as CollectionSlug, where, req, limit: 0, pagination: false })).docs

      /** The sessions in the database go in this transaction, and copies elsewhere right after. */
      const endSessions = async (users: ID[], req: Update['req']) => {
        const { betterAuth } = payload as unknown as { betterAuth?: { $context?: Promise<AuthContext> } }
        const { internalAdapter, options } = (await betterAuth?.$context) ?? {}
        if (!sessions || !payload.collections[sessions.collection as CollectionSlug]) {
          for (const id of users) await internalAdapter?.deleteUserSessions(String(id))
          return
        }

        const collection = sessions.collection as CollectionSlug
        const theirs: Where = { [sessions.user]: { in: users } }
        const where: Where = sessions.impersonatedBy ? { or: [theirs, { [sessions.impersonatedBy]: { in: users.map(String) } }] } : theirs
        const copies = options?.secondaryStorage &&
          (await adapter.find<Record<string, string>>({ collection, where, req, limit: 0, pagination: false })).docs.map((session) => session[sessions.token])
        const { errors } = await payload.delete({ collection, where, overrideAccess: true, depth: 0, req })
        for (const token of copies ?? []) await options?.secondaryStorage?.delete(token)
        if (errors.length > 0) throw new Error(errors[0].message)
      }

      const endingSessions = <A extends Update, R>(update: (args: A) => Promise<R>) => async (args: A): Promise<R> => {
        const { collection, data, id, req, where } = args
        const { [fields.banned]: banned, [fields.banExpires]: expires } = (data ?? {}) as Record<string, unknown>
        // Moving the end of a ban can start it again.
        if (collection !== usersSlug || !(banned || (banned === undefined && expires !== undefined))) return update.call(adapter, args)

        const ids = id !== undefined ? [id] : (await findUsers(where, req)).map((user) => user.id)
        const result = await update.call(adapter, args)
        const users = ids.length > 0 ? (await findUsers({ id: { in: ids } }, req)).filter((user) => hasBan(user, fields)).map((user) => user.id) : []
        if (users.length === 0) return result
        try {
          await endSessions(users, req)
        } catch (error) {
          // The ban itself matters more.
          console.error(
            `[payload-better-auth] User ${users.join(', ')} was banned, but not all of their sessions could be ended. ` +
            'Payload refuses those, Better Auth\'s own endpoints may not:', error
          )
        }
        return result
      }

      adapter.updateOne = endingSessions(adapter.updateOne) as typeof adapter.updateOne
      adapter.updateMany = endingSessions(adapter.updateMany) as typeof adapter.updateMany
      return adapter
    },
  }
}
