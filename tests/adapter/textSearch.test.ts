import { admin } from 'better-auth/plugins'
import { afterEach, expect, it, vi } from 'vitest'
import { startSite } from '../payload/site.js'

let site: Awaited<ReturnType<typeof startSite>>
afterEach(async () => { await site?.payload.destroy() })

// One statement seeds more documents than SQLite or Postgres accepts bind parameters.
async function seed(rows: number, nameExpression: string) {
  const db = site.payload.db
  const series = db.name === 'postgres' ? 'select generate_series(1, ' + rows + ')'
    : 'values (1) union all select n + 1 from series where n < ' + rows
  const query = 'with recursive series(n) as (' + series + ') insert into users (email, name) ' +
    "select n || '@example.test', " + nameExpression + ' from series'
  if (db.name === 'postgres') await db.pool.query(query)
  else await db.client.execute(query)
}

it.each(['starts_with', 'ends_with'] as const)('%s respects case unless insensitive is requested', async operator => {
  site = await startSite('serial')
  await seed(2, "case n when 1 then 'north' else 'NORTH' end")
  const { adapter } = await site.payload.betterAuth.$context
  const term = { field: 'name', operator, value: 'north' }
  for (const [clause, names] of [[term, ['north']], [{ ...term, mode: 'insensitive' }, ['NORTH', 'north']]] as const) {
    const where = [clause]
    const rows = await adapter.findMany<{ name: string }>({ model: 'user', where })
    expect.soft(rows.map(row => row.name).sort()).toEqual(names)
    expect.soft(await adapter.count({ model: 'user', where })).toBe(names.length)
  }
  expect(await adapter.deleteMany({ model: 'user', where: [term] })).toBe(1)
  expect(await adapter.findMany({ model: 'user' })).toEqual([expect.objectContaining({ name: 'NORTH' })])
})

it('finds John by john in admin user search and counts the same match', async () => {
  site = await startSite('serial', { plugins: [admin()] })
  const client = site.browser()
  await client.signUp('John')
  const result = await client.fetch('/auth/admin/list-users?searchField=name&searchValue=john')
  expect(result.status).toBe(200)
  expect(result.json).toMatchObject({ total: 1, users: [{ name: 'John' }] })
  // A single-record lookup uses the exact spelling even though the admin list folds case.
  const { adapter } = await site.payload.betterAuth.$context
  expect(await adapter.findOne({ model: 'user', where: [{ field: 'name', operator: 'contains', value: 'john' }] })).toBeNull()
})

it('deleteMany with contains leaves the other spelling alone', async () => {
  site = await startSite('serial')
  await seed(2, "case n when 1 then 'John' else 'john' end")
  const { adapter } = await site.payload.betterAuth.$context
  expect(await adapter.deleteMany({ model: 'user', where: [{ field: 'name', operator: 'contains', value: 'john' }] })).toBe(1)
  expect(await adapter.findMany({ model: 'user' })).toEqual([expect.objectContaining({ name: 'John' })])
})

it('finds a prefix behind 1,001 other candidates before applying the page limit', async () => {
  site = await startSite('serial')
  await seed(1002, "case n when 1 then 'north' else 'anorth' || n end")
  const { adapter } = await site.payload.betterAuth.$context
  const where = [{ field: 'name', operator: 'starts_with' as const, value: 'north' }]
  expect.soft(await adapter.findOne({ model: 'user', where })).toMatchObject({ name: 'north' })
  expect(await adapter.findMany({ model: 'user', where, sortBy: { field: 'id', direction: 'desc' }, limit: 10 }))
    .toEqual([expect.objectContaining({ name: 'north' })])
})

it('pages and counts 100,000 users with an admin search', async () => {
  site = await startSite('serial', { plugins: [admin()], usersHooks: { beforeOperation: [({ args }) => args] } })
  const client = site.browser()
  await client.signUp('owner')
  await seed(100000, "case n % 4 when 0 then 'A' else 'a' end || n")
  const find = vi.spyOn(site.payload.db, 'find')
  const result = await client.fetch('/auth/admin/list-users?searchField=name&searchValue=a&sortBy=id&sortDirection=asc&limit=10&offset=65534')
  expect(result.status).toBe(200)
  expect(result.json.total).toBe(100000)
  expect(result.json.users.map((user: { name: string }) => user.name))
    .toEqual(Array.from({ length: 10 }, (_, i) => 65535 + i).map(n => (n % 4 ? 'a' : 'A') + n))
  expect(find.mock.calls.length).toBeLessThan(10)
  for (const [query] of find.mock.calls) expect(query.limit ?? 0).toBeLessThanOrEqual(10)
}, 60000)


it('matches the default locale for sensitive and insensitive searches', async () => {
  site = await startSite('serial', {
    latePlugins: [config => ({
      ...config, localization: { defaultLocale: 'en', locales: ['en', 'fr'] },
      collections: config.collections?.map(c => c.slug !== 'users' ? c : {
        ...c, fields: c.fields.map(f => 'name' in f && f.name === 'name' ? { ...f, localized: true } : f),
      }),
    })],
  })
  const user = await site.payload.create({ collection: 'users', overrideAccess: true, data: { name: 'North', email: 'owner@example.test' } })
  await site.payload.update({ collection: 'users', id: user.id, locale: 'fr', overrideAccess: true, data: { name: 'south' } })
  const { adapter } = await site.payload.betterAuth.$context
  for (const [value, mode, count] of [['orth', 'sensitive', 1], ['NORTH', 'sensitive', 1], ['NORTH', 'insensitive', 1], ['south', 'insensitive', 0]] as const) {
    expect.soft(await adapter.count({ model: 'user', where: [{ field: 'name', operator: 'contains', mode, value }] })).toBe(count)
  }
  for (const [value, count] of [['NORTH', 1], ['SOUTH', 0]] as const) {
    expect(await adapter.count({ model: 'user', where: [{ field: 'name', operator: 'eq', mode: 'insensitive', value }] })).toBe(count)
  }
})

it.each(['beforeOperation', 'afterOperation'] as const)('keeps a prefix filter intact when %s copies it', async hook => {
  site = await startSite('serial', { usersHooks: {
    [hook]: [({ args }: { args: { where?: unknown } }) => {
      if (args.where) args.where = structuredClone(args.where)
    }],
  } })
  await seed(2, "case n when 1 then 'north' else 'up north' end")
  const { adapter } = await site.payload.betterAuth.$context
  const where = [{ field: 'name', operator: 'starts_with' as const, value: 'north' }]
  expect(await adapter.findMany({ model: 'user', where })).toEqual([expect.objectContaining({ name: 'north' })])
  expect(await adapter.deleteMany({ model: 'user', where })).toBe(1)
})

it('excludes null from not_in and keeps Payload null handling for ne', async () => {
  site = await startSite('serial')
  await seed(3, "case n when 1 then 'east' when 2 then 'west' end")
  const { adapter } = await site.payload.betterAuth.$context
  for (const mode of ['sensitive', 'insensitive'] as const) {
    for (const operator of ['not_in', 'ne'] as const) {
      const term = mode === 'insensitive' ? 'EAST' : 'east'
      const where = [{ field: 'name', operator, mode, value: operator === 'ne' ? term : [term] }]
      const rows = await adapter.findMany({ model: 'user', where, sortBy: { field: 'id', direction: 'asc' } })
      expect(rows.map(row => row.name)).toEqual(operator === 'ne' ? ['west', null] : ['west'])
    }
  }
})
