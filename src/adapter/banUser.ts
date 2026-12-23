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
type Update = { collection: string; data?: object; id?: ID; req?: Partial<PayloadRequest>; where?: Where }

export type BanOptions = {
  usersSlug: string
  fields: Parameters<typeof hasBan>[1]
  /** Where sessions are, and the fields that name whose they are and which administrator took them over. */
  sessions: { collection: string; user: string; impersonatedBy?: string }
}

export function endSessionsWithBan(db: NonNullable<Config['db']>, { usersSlug, fields, sessions }: BanOptions): NonNullable<Config['db']> {
  if (!db.init) return db
  return {
    ...db,
    init: (args) => {
      const adapter = db.init(args)
      const { payload } = args

      const endingSessions = <A extends Update, R>(update: (args: A) => Promise<R>) => async (args: A): Promise<R> => {
        const { collection, data, id, req, where: which } = args
        if (collection !== usersSlug || !data || !hasBan(data, fields)) return update.call(adapter, args)

        const users = id !== undefined
          ? [id]
          : (await adapter.find<{ id: ID }>({ collection: usersSlug as CollectionSlug, where: which, req, limit: 0, pagination: false })).docs.map((user) => user.id)
        const result = await update.call(adapter, args)
        if (users.length === 0 || !payload.collections[sessions.collection as CollectionSlug]) return result
        const banned: Where = { [sessions.user]: { in: users } }
        const where: Where = sessions.impersonatedBy ? { or: [banned, { [sessions.impersonatedBy]: { in: users.map(String) } }] } : banned
        const { errors } = await payload.delete({
          collection: sessions.collection as CollectionSlug, where, overrideAccess: true, depth: 0, req,
        })
        if (errors.length > 0) {
          console.error(
            `[payload-better-auth] User ${users.join(', ')} was banned, but not all of their sessions could be deleted. ` +
            'Payload refuses those, Better Auth\'s own endpoints may not:', errors[0].message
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
