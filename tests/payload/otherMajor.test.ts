/**
 * An npm workspace can give a Payload 3 app and a Payload 4 app one shared copy of this
 * plugin, which then loads a Payload the site doesn't run on.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { betterAuth } from 'better-auth'
import type { Config, SanitizedConfig } from 'payload'
import { describe, expect, it, vi } from 'vitest'
import { createBetterAuthPlugin } from '../../src/index.js'
import { onPayload4 } from '../setup/major.js'

const installed = (major: 3 | 4, name: string) =>
  fileURLToPath(new URL(`../../${major === 4 ? 'compat/payload-4/' : ''}node_modules/${name}/dist/index.js`, import.meta.url))
const [ours, other] = onPayload4 ? [4, 3] as const : [3, 4] as const

/** Start a site on the given Payload, with the plugin on the Payload under test. */
async function start(major: 3 | 4) {
  const { buildConfig, getPayload } = await import(installed(major, 'payload')) as {
    buildConfig: (config: Config) => Promise<SanitizedConfig>
    getPayload: typeof import('payload').getPayload
  }
  const { sqliteAdapter } = await import(installed(major, '@payloadcms/db-sqlite')) as typeof import('@payloadcms/db-sqlite')
  const db = sqliteAdapter({ client: { url: ':memory:' } })
  const connect = vi.fn()
  const createAuth = vi.fn(() => betterAuth({ secret: 'secret-secret-secret-secret-secret', baseURL: 'http://localhost:3000' }))
  const config = await buildConfig({
    secret: 'secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    admin: { importMap: { autoGenerate: false } },
    collections: [{ slug: 'users', auth: true, fields: [] }],
    db: { ...db, init: (args) => {
      const adapter = db.init(args)
      const original = adapter.connect!.bind(adapter)
      return Object.assign(adapter, { connect: (...options: Parameters<typeof original>) => { connect(); return original(...options) } })
    } },
    plugins: [createBetterAuthPlugin({ createAuth })],
  })
  const payload = await getPayload({ config, key: `major-${major}` }).catch((error: Error) => error)
  if (!(payload instanceof Error)) await payload.destroy()
  return { payload, connect, createAuth }
}

describe.skipIf(!existsSync(installed(4, 'payload')))('one copy of the plugin for two versions of Payload', () => {
  it('refuses a site on the other version, before the database is touched', async () => {
    const { payload, connect, createAuth } = await start(other)
    expect(payload).toBeInstanceOf(Error)
    expect((payload as Error).message).toMatch(new RegExp(`loaded Payload ${ours}, but your site runs on Payload ${other}`))
    expect(connect).not.toHaveBeenCalled()
    expect(createAuth).not.toHaveBeenCalled()
  }, 60_000)

  it('starts a site on its own version', async () => {
    const { payload, connect, createAuth } = await start(ours)
    expect(payload).not.toBeInstanceOf(Error)
    expect(connect).toHaveBeenCalled()
    expect(createAuth).toHaveBeenCalled()
  }, 60_000)
})
