import type { BasePayload, Config } from 'payload'
import * as payloadExports from 'payload'
import { getRoleField } from '../utils/access.js'

/** The Payload this plugin loaded. Payload 3 has `createLocalReq`, which Payload 4 dropped. */
export const payloadMajor = 'createLocalReq' in payloadExports ? 3 : 4

/**
 * Stop a site whose Payload is not the one this plugin loaded, as in an npm workspace
 * where a Payload 3 app and a Payload 4 app share one copy of the plugin. Its admin
 * components and requests would be made for the wrong major. Payload asks for the
 * database adapter before it connects, so nothing has been written yet.
 */
export function refuseAnotherPayload(config: Config): Config {
  const { db } = config
  if (!db?.init) return config
  return {
    ...config,
    db: {
      ...db,
      init: (args) => {
        // Payload 4 gives every collection a `validate` rule. Payload 3 has none.
        const site = args.payload.config.collections.some(({ access }) => 'validate' in access) ? 4 : 3
        if (site !== payloadMajor) {
          throw new Error(
            `[payload-better-auth] This plugin loaded Payload ${payloadMajor}, but your site runs on Payload ${site}. ` +
            'If several apps share one node_modules, give each app its own copy of the plugin and of `payload`. ' +
            'Nothing was written to the database.'
          )
        }
        return db.init(args)
      },
    },
  }
}

type Rule = (args: Record<string, unknown>) => unknown

/**
 * Payload opens an operation without a rule to every signed-in user. On the users
 * collection that lets anyone make themselves an admin with one request, so say so at
 * every start. It is a warning: stopping would take down sites that already run.
 *
 * It asks the rules themselves, on behalf of a made-up member, once every plugin has had
 * its say. So it sees missing rules, the site's own and wrapped ones alike. It can't see
 * hooks, and a rule that fails for the made-up member isn't judged.
 */
export async function warnAboutOpenUsers(payload: BasePayload): Promise<void> {
  for (const { access, auth, flattenedFields, slug } of payload.config.collections) {
    if (!auth.strategies?.some(({ name }) => name === 'better-auth')) continue

    const roleField = getRoleField(payload.config)
    const role = flattenedFields.find(({ name }) => name === roleField) as
      { access?: { update?: Rule }; defaultValue?: unknown; hasMany?: boolean } | undefined
    const [self, other] = payload.db.defaultIDType === 'number'
      ? [2147483646, 2147483647]
      : ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
    const lowest = typeof role?.defaultValue === 'string' ? role.defaultValue : 'user'
    const member = { id: self, collection: slug, email: 'member@example.invalid', [roleField]: role?.hasMany ? [lowest] : lowest }

    const ask = async (rule: unknown, user: object | null, args: Record<string, unknown>) => {
      // How Payload 3 treats a rule that was set to `undefined`.
      if (!rule) return Boolean(user)
      const req = { user, payload, payloadAPI: 'REST', headers: new Headers(), context: {}, query: {}, t: (key: string) => key }
      try {
        return await (rule as Rule)({ req, ...args })
      } catch {
        return undefined
      }
    }

    const problems: string[] = []
    const data = { [roleField]: 'admin' }
    const updatesOwn = await ask(access.update, member, { id: self, data })
    const updatesOthers = await ask(access.update, member, { id: other, data })
    const changesRole = role && (!role.access?.update || (await ask(role.access.update, member, {
      id: self, data, siblingData: data, doc: member,
    })))
    if (updatesOwn && changesRole) {
      problems.push(`\`access.update\` lets any signed-in user change \`${roleField}\` on their own account, so anyone can make themselves an admin.`)
    }
    if (updatesOthers === true) problems.push('`access.update` lets any signed-in user change other users.')
    if ((await ask(access.delete, member, { id: other })) === true) {
      problems.push('`access.delete` lets any signed-in user delete other users.')
    }
    // A rule that lets anonymous visitors in is meant for sign-up. The role guard looks after that one.
    if ((await ask(access.create, member, { data })) && !(await ask(access.create, null, { data }))) {
      problems.push('`access.create` lets any signed-in user add users.')
    }

    if (problems.length === 0) continue
    console.warn(
      `\n⚠️  [payload-better-auth] SECURITY: the "${slug}" collection is open to every signed-in user.\n` +
      problems.map((problem) => `   ${problem}\n`).join('') +
      '\n   A missing rule lets every signed-in user in. Fix, on that collection:\n' +
      "       import { canUpdateOwnFields, isAdmin } from '@delmaredigital/payload-better-auth'\n" +
      "       access: { create: isAdmin(), update: canUpdateOwnFields({ allowedFields: ['name'] }), delete: isAdmin(), ... }\n" +
      '   Then check who has the admin role. Sign-up through Better Auth keeps working.\n'
    )
  }
}
