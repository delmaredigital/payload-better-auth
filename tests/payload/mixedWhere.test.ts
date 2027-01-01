import { afterEach, expect, it } from 'vitest'
import { startSite } from './site.js'

let site: Awaited<ReturnType<typeof startSite>>
afterEach(async () => { await site?.payload.destroy() })

const methods = ['findOne', 'findMany', 'count', 'update', 'updateMany', 'delete', 'deleteMany', 'consumeOne', 'incrementOne'] as const
it.each(methods)('%s requires both AND clauses and either OR clause', async method => {
  site = await startSite('serial', {
    plugins: [{ id: 'cards', schema: { card: { fields: {
      label: { type: 'string' }, seq: { type: 'number' }, hits: { type: 'number' },
    } } } }],
    collections: { customizeCollection: (model, c) => model === 'card' ? { ...c, defaultSort: '-seq' } : c },
  })
  // 1 misses the threshold, 10 misses both suffixes, and 11 misses the prefix.
  const rows = [[1, 'north_east'], [8, 'north_east'], [9, 'north_west'], [10, 'north'], [11, 'west']] as const
  for (const [seq, label] of rows) {
    await site.payload.create({ collection: 'cards', data: { seq, label, hits: 0 }, overrideAccess: true })
  }
  const { adapter } = await site.payload.betterAuth.$context
  const query = { model: 'card', where: [
    { field: 'label', operator: 'starts_with', value: 'north' },
    { field: 'label', operator: 'ends_with', value: 'east', connector: 'OR' },
    { field: 'label', operator: 'ends_with', value: 'west', connector: 'OR' },
    { field: 'seq', operator: 'gt', value: 6, connector: 'AND' },
  ] } satisfies Parameters<typeof adapter.findOne>[0]
  if (method === 'findOne') expect(await adapter.findOne(query)).toMatchObject({ seq: 9 })
  else if (method === 'findMany') expect((await adapter.findMany<{ seq: number }>(query)).map(row => row.seq)).toEqual([9, 8])
  else if (method === 'count') expect(await adapter.count(query)).toBe(2)
  else {
    await adapter.transaction(async tx => {
      if (method === 'incrementOne') expect(await tx.incrementOne({ ...query, increment: { hits: 1 } })).toMatchObject({ seq: 9 })
      else if (method === 'consumeOne') expect(await tx.consumeOne(query)).toMatchObject({ seq: 9 })
      else if (method === 'update' || method === 'updateMany') await tx[method]({ ...query, update: { hits: 1 } })
      else await tx[method](query)
    })
    const { docs } = await site.payload.find({ collection: 'cards', sort: 'seq', overrideAccess: true })
    if (method === 'delete' || method === 'deleteMany' || method === 'consumeOne') {
      expect(docs.map(row => row.seq)).toEqual(method === 'consumeOne' ? [1, 8, 10, 11] : [1, 10, 11])
    } else {
      expect(docs.map(row => row.hits)).toEqual(method === 'incrementOne' ? [0, 0, 1, 0, 0] : [0, 1, 1, 0, 0])
    }
  }
})
