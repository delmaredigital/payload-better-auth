/**
 * Every Local API call must state its access posture. Payload 3 skips access
 * control by default and Payload 4 checks it, so a call that leaves it out does
 * one thing on one major and another on the next.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const src = fileURLToPath(new URL('../../src', import.meta.url))
const CALL = /payload!?\s*\??\.(find|findByID|findDistinct|findVersions|findVersionByID|findGlobal|create|update|updateGlobal|delete|count|countVersions|duplicate|restoreVersion|login|forgotPassword|resetPassword|unlock|verifyEmail)\s*(?:<[^>]*>)?\(/g

/** The text of a call's arguments, from its opening parenthesis to the matching one. */
function argumentsAt(source: string, open: number): string {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++
    if (source[i] === ')' && --depth === 0) return source.slice(open, i + 1)
  }
  throw new Error('unbalanced parentheses')
}

it('states overrideAccess in every Local API call', () => {
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file))
  let calls = 0
  const unstated: string[] = []
  for (const file of files) {
    const source = readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const match of source.matchAll(CALL)) {
      calls++
      const args = argumentsAt(source, match.index + match[0].length - 1)
      if (!/\boverrideAccess:/.test(args)) unstated.push(`${file}: ${match[0]}`)
    }
  }
  expect(calls).toBeGreaterThan(25)
  expect(unstated).toEqual([])
})
