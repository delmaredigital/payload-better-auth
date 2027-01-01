import { afterEach, expect, it, vi } from 'vitest'
import { startSite } from '../payload/site.js'

let site: Awaited<ReturnType<typeof startSite>>
afterEach(async () => { await site?.payload.destroy() })

it.skipIf(process.env.POSTGRES_URL).each(['sensitive', 'insensitive'] as const)(
  'keeps D1 %s text lookups and writes within 100 bound parameters', async mode => {
    site = await startSite('serial', {
      plugins: [{ id: 'cards', schema: { card: { fields: { label: { type: 'string' }, marked: { type: 'boolean' } } } } }],
    })
    const { payload } = site
    const db = payload.db
    db.limitedBoundParameters = true
    await db.client.execute(`with recursive series(n) as (values(1) union all select n+1 from series where n<300)
      insert into cards(label) select 'North' || n || 'East' from series`)
    await db.client.execute("insert into cards(label) values ('south')")
    const execute = db.client.execute.bind(db.client)
    const binds: number[] = []
    const record = (stmt: string | { args?: unknown[] }) => {
      const count = typeof stmt === 'string' ? 0 : stmt.args?.length ?? 0
      binds.push(count)
      if (count > 100) throw new Error('D1 bound parameter limit exceeded')
    }
    const batch = db.client.batch.bind(db.client)
    vi.spyOn(db.client, 'batch').mockImplementation((statements, ...args) => {
      statements.forEach(record)
      return batch(statements, ...args)
    })
    vi.spyOn(db.client, 'execute').mockImplementation(async stmt => {
      record(stmt)
      return execute(stmt)
    })
    const { adapter } = await payload.betterAuth.$context
    const query = (operator: 'starts_with' | 'ends_with' | 'contains', value: string) => ({
      model: 'card', where: [{ field: 'label', mode, operator, value: mode === 'insensitive' ? value.toUpperCase() : value }],
    })
    expect(await adapter.findMany({ ...query('starts_with', 'North'), limit: 350 })).toHaveLength(300)
    expect(await adapter.count(query('ends_with', 'East'))).toBe(300)

    const page = await adapter.findMany({ ...query('starts_with', 'North'), sortBy: { field: 'id', direction: 'desc' }, offset: 255, limit: 3 })
    expect(page.map(row => row.label)).toEqual(['North45East', 'North44East', 'North43East'])
    expect(await adapter.updateMany({ ...query('contains', 'orth'), update: { marked: true } })).toBe(300)
    expect((await execute('select count(*) as n from cards where marked = 1')).rows[0].n).toBe(300)
    expect(await adapter.consumeOne(query('starts_with', 'North300'))).toMatchObject({ label: 'North300East' })
    // The safe contains guard still excludes a row moved after the candidate read.
    if (mode === 'sensitive') {
      const remove = payload.delete.bind(payload)
      vi.spyOn(payload, 'delete').mockImplementationOnce(async args => {
        await execute("update cards set label = 'moved' where id = 99")
        return remove(args)
      })
    }
    expect(await adapter.deleteMany(query('ends_with', '99East'))).toBe(mode === 'sensitive' ? 2 : 3)
    expect((await execute('select count(*) as n from cards')).rows[0].n).toBe(mode === 'sensitive' ? 298 : 297)
    expect(binds.length).toBeGreaterThan(0)
    expect(Math.max(...binds)).toBeLessThanOrEqual(100)
  },
)
