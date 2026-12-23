/**
 * The entries that differ per Payload major: which of them the plugin puts in the
 * admin config, and what each may import. A wrong import here breaks the build of
 * every site on the other major, or without Next.js.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Config } from 'payload'
import { apiKey } from '@better-auth/api-key'
import { passkey } from '@better-auth/passkey'
import { twoFactor } from 'better-auth/plugins'
import { createBetterAuthPlugin } from '../../src/plugin/index.js'
import { onPayload4 } from '../setup/major.js'

const root = fileURLToPath(new URL('../..', import.meta.url))
const NAME = '@delmaredigital/payload-better-auth'
const entries = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports as Record<string, { import: string; types: string }>

/** The source file of an entry, such as `./rsc`. */
function sourceOf(entry: string): string {
  const base = join(root, entries[entry].import.replace('./dist/', 'src/').replace(/\.js$/, ''))
  const file = ['.ts', '.tsx'].map((ext) => base + ext).find(existsSync)
  if (!file) throw new Error(`${entry} has no source file at ${base}`)
  return file
}

/** Every package that an entry loads, through all the files it reaches. Types are left out. */
function packagesOf(file: string, seen = new Set<string>(), packages = new Set<string>()): Set<string> {
  if (seen.has(file)) return packages
  seen.add(file)
  const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const [statement, , specifier] of source.matchAll(/^(import|export)\b(?! type\b)[^'"]*?['"]([^'"\n]+)['"]/gm)) {
    if (/^(import|export)\s+(const|function|async|default|class)\b/.test(statement)) continue
    if (!specifier.startsWith('.')) {
      packages.add(specifier)
      continue
    }
    const base = resolve(dirname(file), specifier.replace(/\.js$/, ''))
    const next = ['.ts', '.tsx'].map((ext) => base + ext).find(existsSync)
    if (!next) throw new Error(`${specifier} in ${file} was not found`)
    packagesOf(next, seen, packages)
  }
  return packages
}

const isNext = (name: string) => /^(next|@payloadcms\/next)(\/|$)/.test(name)
const payload4Entries = Object.keys(entries).filter((entry) => entry.endsWith('/payload-4'))

function injectedPaths(): string[] {
  const plugins = [twoFactor(), apiKey(), passkey()]
  const config = [{ disableLoginView: false }, { disableLoginView: true }].map((login) =>
    createBetterAuthPlugin({ createAuth: () => ({}), admin: { ...login, betterAuthOptions: { plugins } } })({
      collections: [{ slug: 'users', auth: { disableLocalStrategy: true, strategies: [] }, fields: [] }],
    } as unknown as Config),
  )
  return [...new Set(JSON.stringify(config).match(/@delmaredigital\/payload-better-auth[\w/.-]*#\w+/g))].sort()
}

describe('admin components in the config', () => {
  it('load from the entries of the Payload that runs', () => {
    const own = onPayload4 ? '/payload-4' : ''
    expect(injectedPaths()).toEqual([
      `${NAME}/components${own}#BeforeLogin`,
      `${NAME}/components${own}#LogoutButton`,
      `${NAME}/components${own}#TwoFactorField`,
      `${NAME}/components/management#SecurityNavLinks`,
      `${NAME}/components/passkey#PasskeysField`,
      `${NAME}/rsc${own}#LoginViewWrapper`,
      `${NAME}/rsc/api-key${own}#ApiKeysView`,
    ].sort())
  })

  it('exist in those entries', () => {
    for (const path of injectedPaths()) {
      const [entry, name] = path.replace(NAME, '.').split('#')
      expect(readFileSync(sourceOf(entry), 'utf8'), path).toMatch(new RegExp(`export \\{[^}]*\\b${name}\\b`))
    }
  })

  it('need no Next.js on Payload 4, where it is optional', () => {
    if (!onPayload4) return
    for (const path of injectedPaths()) {
      expect([...packagesOf(sourceOf(path.replace(NAME, '.').split('#')[0]))].filter(isNext), path).toEqual([])
    }
  })
})

describe('entries per major', () => {
  it('exist for everything that needs one', () => {
    const needNext = Object.keys(entries)
      .filter((entry) => entries[entry].import && [...packagesOf(sourceOf(entry))].some(isNext))
    expect(payload4Entries.sort()).toEqual(needNext.map((entry) => `${entry}/payload-4`).sort())
  })

  it.each(payload4Entries)('%s exports what the entry without it does, and loads no Next.js', (entry) => {
    const names = (file: string) => [...readFileSync(file, 'utf8').matchAll(/export (?:type )?\{([^}]*)\}/g)]
      .flatMap((match) => match[1].split(',').map((name) => name.trim()).filter(Boolean)).sort()
    expect(names(sourceOf(entry))).toEqual(names(sourceOf(entry.replace('/payload-4', ''))))
    expect([...packagesOf(sourceOf(entry))].filter(isNext)).toEqual([])
  })

  it('leave Payload 4’s own modules out of the entries that Payload 3 loads', () => {
    for (const entry of Object.keys(entries).filter((name) => entries[name].import && !name.endsWith('/payload-4'))) {
      expect([...packagesOf(sourceOf(entry))], entry).not.toContain('@payloadcms/ui/rsc')
    }
  })
})
