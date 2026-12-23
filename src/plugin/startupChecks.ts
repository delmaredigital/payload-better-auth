import type { CollectionConfig, Config, Field } from 'payload'
import * as payloadExports from 'payload'
import { getRoleField, opensToMembers } from '../utils/access.js'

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

function findField(fields: Field[], name: string): Field | undefined {
  for (const field of fields) {
    if ('name' in field && field.name === name) return field
    const inner = field.type === 'row' || field.type === 'collapsible'
      ? field.fields
      : field.type === 'tabs' ? field.tabs.flatMap((tab) => ('name' in tab && tab.name ? [] : tab.fields)) : []
    const found = findField(inner, name)
    if (found) return found
  }
  return undefined
}

const usesBetterAuth = ({ auth }: CollectionConfig) =>
  typeof auth === 'object' && auth.strategies?.some(({ name }) => name === 'better-auth')

/**
 * Payload opens an operation without a rule to every signed-in user. On the users
 * collection that lets anyone make themselves an admin with one request, so say so at
 * every start. It is a warning: stopping would take down sites that already run.
 *
 * It only reports what it can be sure of: a missing rule, and our own helpers that let
 * people change every field of their record. A rule of the site's own is not judged.
 */
export function warnAboutOpenUsers(config: Config): void {
  for (const collection of (config.collections ?? []).filter(usesBetterAuth)) {
    const { access = {}, slug } = collection
    const problems: string[] = []

    const open = (['create', 'update', 'delete'] as const).filter((operation) => !access[operation])
    if (open.length > 0) {
      problems.push(
        `It has no rule for ${open.map((operation) => `\`access.${operation}\``).join(', ')}, so Payload lets every ` +
        `signed-in user ${open.join(' and ')} any user${open.includes('delete') && open.length === 1 ? '' : ', roles included'}.`
      )
    }

    const roleField = getRoleField(config)
    const role = findField(collection.fields, roleField)
    if (access.update && opensToMembers.has(access.update) && role && !(role as { access?: { update?: unknown } }).access?.update) {
      problems.push(
        `Its \`access.update\` lets people change every field of their own record, and \`${roleField}\` has no \`access.update\` ` +
        'of its own, so anyone can make themselves an admin.'
      )
    }

    if (problems.length === 0) continue
    console.warn(
      `\n⚠️  [payload-better-auth] SECURITY: the "${slug}" collection is open to every signed-in user.\n` +
      problems.map((problem) => `   ${problem}\n`).join('') +
      '\n   → Fix, on that collection:\n' +
      "       import { canUpdateOwnFields, isAdmin } from '@delmaredigital/payload-better-auth'\n" +
      "       access: { create: isAdmin(), update: canUpdateOwnFields({ allowedFields: ['name'] }), delete: isAdmin(), ... }\n" +
      `   → Then check who has the admin role. Sign-up through Better Auth keeps working.\n`
    )
  }
}
