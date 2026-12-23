/**
 * Does the newest Payload of each major we support still use our exact `drizzle-orm`?
 * The scheduled canary runs this. Prints a line per major, exits 1 on a difference.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'

const NAME = '@payloadcms/drizzle'
const view = (...args) => JSON.parse(execFileSync('npm', ['view', ...args, '--json'], { encoding: 'utf8' }))

/** npm lists versions in ascending order. Canary and internal builds don't count; a beta does until there is a release. */
export function newestOf(major, versions) {
  const ours = versions.filter((version) => version.startsWith(`${major}.`))
  return ours.findLast((version) => !version.includes('-')) ?? ours.findLast((version) => /-(beta|rc)\./.test(version))
}

if (import.meta.main) {
  const pinned = JSON.parse(readFileSync('package.json', 'utf8')).dependencies['drizzle-orm']
  const versions = view(NAME, 'versions')
  const upstream = [3, 4].map((major) => {
    const version = newestOf(major, versions)
    if (!version) throw new Error(`No ${NAME} for Payload ${major}`)
    const requires = view(`${NAME}@${version}`, 'dependencies')['drizzle-orm']
    if (typeof requires !== 'string') throw new Error(`${NAME}@${version} names no drizzle-orm`)
    console.log(`Our Drizzle pin: ${pinned}; ${NAME}@${version} requires: ${requires}`)
    return { version, requires }
  })
  const different = upstream.filter(({ requires }) => requires !== pinned)
  const summary = different.map(({ version, requires }) => `${requires} (${NAME}@${version})`).join(', ')
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `pinned=${pinned}\nupstream=${summary}\nmismatch=${different.length > 0}\n`)
  }
  if (different.length > 0) process.exitCode = 1
}
