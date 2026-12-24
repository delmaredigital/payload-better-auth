import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { onPayload4 } from '../setup/major.js'

const compat = new URL('../../compat/payload-4/package.json', import.meta.url)
const require = createRequire(onPayload4 ? compat : import.meta.url)
const uiDist = (() => {
  const entry = dirname(require.resolve('@payloadcms/ui'))
  return entry.slice(0, entry.lastIndexOf('/dist') + '/dist'.length)
})()
const components = fileURLToPath(new URL('../../src/components', import.meta.url))

function filesUnder(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(full, ext)
    return ext.test(entry.name) ? [full] : []
  })
}

describe('telling the majors apart in the browser', () => {
  it('looks for an export that only the UI package of Payload 4 has', () => {
    expect(JSON.parse(readFileSync(join(uiDist, '../package.json'), 'utf8')).version).toMatch(onPayload4 ? /^4\./ : /^3\./)
    const exported = readFileSync(join(uiDist, 'exports/client/index.d.ts'), 'utf8')
    expect(/\bRouterAdapterContext\b/.test(exported)).toBe(onPayload4)
  })

  it.each([
    [{ RouterAdapterContext: {} }, true],
    [{ useConfig: () => ({}) }, false],
  ])('reads it from the package that is installed (%#)', async (ui, expected) => {
    vi.resetModules()
    vi.doMock('@payloadcms/ui', () => ui)
    expect((await import('../../src/components/payloadMajor.js')).isPayload4).toBe(expected)
    vi.doUnmock('@payloadcms/ui')
  })
})

// A CSS variable that does not exist fails silently in the browser: the
// declaration is dropped. So check every one the components use on this major
// against the CSS that Payload ships for it.
describe('admin component styles', () => {
  it('use only CSS variables that the installed @payloadcms/ui defines', async () => {
    vi.resetModules()
    vi.doMock('../../src/components/payloadMajor.js', () => ({ isPayload4: onPayload4 }))
    const theme = await import('../../src/components/theme.js')
    const used = new Set(JSON.stringify([theme.color, theme.radius, theme.font, theme.space(2)]).match(/--[\w-]+/g))
    expect(used.size).toBeGreaterThan(20)

    const defined = new Set<string>()
    // Payload 3 ships its variables as SCSS.
    for (const file of filesUnder(uiDist, /\.s?css$/)) {
      for (const match of readFileSync(file, 'utf8').matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1])
    }
    const missing = [...used].filter((name) => !defined.has(name)).sort()
    expect(missing).toEqual([])
  })

  it.each([false, true])('gives headings a size of their own, larger than the text (Payload 4: %s)', async (isPayload4) => {
    vi.resetModules()
    vi.doMock('../../src/components/payloadMajor.js', () => ({ isPayload4 }))
    const { font } = await import('../../src/components/theme.js')
    // Payload 3 has no variables for this, so there they are written out
    if (isPayload4) expect(font.h3).toMatch(/^var\(--text-/)
    else expect([font.small, font.base, font.h4, font.h3, font.h2].map((size) => parseInt(size))).toEqual([13, 14, 16, 20, 24])
  })

  it('all go through theme.ts', () => {
    const direct = filesUnder(components, /\.tsx?$/)
      .filter((file) => !file.endsWith('/theme.ts') && /var\(--/.test(readFileSync(file, 'utf8')))
    expect(direct).toEqual([])
  })
})
