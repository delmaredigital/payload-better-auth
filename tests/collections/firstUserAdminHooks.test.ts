import { describe, it, expect, vi } from 'vitest'
import type { Config } from 'payload'
import { createFirstUserAdminHooks, betterAuthCollections } from '../../src/adapter/collections.js'

type Args = Parameters<ReturnType<typeof createFirstUserAdminHooks>['before']>[0]

type CallReq = { context: Record<string, unknown>; transactionID?: string }

// Payload replaces req.context on every Local API call and clears the
// transaction ID when a failed nested call rolls the transaction back.
function localCall(callReq?: CallReq, error?: Error) {
  if (callReq) callReq.context = { ...callReq.context }
  if (error) {
    if (callReq) delete callReq.transactionID
    throw error
  }
}

function makeReq(opts: {
  user?: unknown
  count?: number
  admins?: Array<{ id: unknown; createdAt?: unknown; role?: string | string[] }>
  transactionID?: string
  countError?: Error
  findError?: Error
  updateError?: Error
}) {
  const count = vi.fn(async ({ req: callReq }: { req?: CallReq }) => {
    localCall(callReq, opts.countError)
    return { totalDocs: opts.count ?? 0 }
  })
  const find = vi.fn(async ({ req: callReq }: { req?: CallReq }) => {
    localCall(callReq, opts.findError)
    return { docs: opts.admins ?? [] }
  })
  const update = vi.fn(async ({ req: callReq }: { req?: CallReq }) => {
    localCall(callReq, opts.updateError)
    return {}
  })
  const req = {
    user: opts.user,
    context: {} as Record<string, unknown>,
    transactionID: opts.transactionID,
    payload: {
      count,
      find,
      update,
    },
  }
  return { req, count, find, update }
}

const { before, after } = createFirstUserAdminHooks({}, 'users')

describe('collections firstUserAdmin before (H1)', () => {
  it('bootstraps the first user as admin and marks the context', async () => {
    const { req, count } = makeReq({ count: 0 })
    const context: Record<string, unknown> = {}
    const data = await before({ data: { email: 'a@x.com' }, operation: 'create', req, context } as unknown as Args)
    expect((data as Record<string, unknown>).role).toBe('admin')
    expect(context.__betterAuthFirstUserAdminAssigned).toBe(true)
    expect(req.context.__betterAuthFirstUserAdminAssigned).toBe(true)
    expect(count).toHaveBeenCalledWith(expect.objectContaining({ req }))
  })

  it('bootstraps only the first user created in the same request transaction', async () => {
    const { req, count } = makeReq({ transactionID: 'transaction-1' })
    const docs: Record<string, unknown>[] = []
    // Uncommitted documents are visible only inside this request's transaction.
    count.mockImplementation(async ({ req: callReq }) => {
      localCall(callReq)
      return { totalDocs: callReq === req ? docs.length : 0 }
    })

    const first = await before({ data: { email: 'first@x.com' }, operation: 'create', req, context: {} } as unknown as Args)
    docs.push(first as Record<string, unknown>)
    const second = await before({ data: { email: 'second@x.com' }, operation: 'create', req, context: {} } as unknown as Args)

    expect((first as Record<string, unknown>).role).toBe('admin')
    expect((second as Record<string, unknown>).role).toBe('user')
    expect(count).toHaveBeenCalledTimes(2)
    expect(count).toHaveBeenNthCalledWith(1, expect.objectContaining({ req }))
    expect(count).toHaveBeenNthCalledWith(2, expect.objectContaining({ req }))
  })

  it('IGNORES a client-supplied role on self-signup (no authenticated admin)', async () => {
    const { req } = makeReq({ count: 1, user: null })
    const data = await before({ data: { email: 'b@x.com', role: 'admin' }, operation: 'create', req, context: {} } as unknown as Args)
    expect((data as Record<string, unknown>).role).toBe('user')
  })

  it('HONORS a role when an authenticated admin performs the create', async () => {
    const { req } = makeReq({ count: 1, user: { id: 1, role: 'admin', collection: 'users' } })
    const data = await before({ data: { email: 'c@x.com', role: 'editor' }, operation: 'create', req, context: {} } as unknown as Args)
    expect((data as Record<string, unknown>).role).toBe('editor')
  })

  it('fails closed to default role when the count check throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = new Error('db down')
    const { req } = makeReq({ user: null, countError: error })
    const data = await before({ data: { email: 'd@x.com', role: 'admin' }, operation: 'create', req, context: {} } as unknown as Args)
    expect((data as Record<string, unknown>).role).toBe('user')
    expect(warn).toHaveBeenCalledWith(expect.any(String), error)
    warn.mockRestore()
  })

  it('propagates count failures after Payload clears the request transaction', async () => {
    const error = new Error('count rolled back')
    const { req } = makeReq({ transactionID: 'transaction-1', countError: error })
    await expect(before({ data: {}, operation: 'create', req, context: req.context } as unknown as Args)).rejects.toBe(error)
    expect(req.transactionID).toBeUndefined()
  })

  it('clears stale bootstrap markers from both contexts before a create', async () => {
    const { req } = makeReq({ count: 1 })
    const context = { __betterAuthFirstUserAdminAssigned: true }
    req.context.__betterAuthFirstUserAdminAssigned = true
    await before({ data: {}, operation: 'create', req, context } as unknown as Args)
    expect(context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
    expect(req.context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
  })

  it('does nothing on non-create operations', async () => {
    const { req } = makeReq({ count: 5 })
    const input = { email: 'e@x.com', role: 'admin' }
    const data = await before({ data: input, operation: 'update', req, context: {} } as unknown as Args)
    expect(data).toBe(input)
  })
})

describe('collections firstUserAdmin after (H2 race convergence)', () => {
  const marked = { __betterAuthFirstUserAdminAssigned: true }

  it('converges using the live context passed by Payload after beforeChange', async () => {
    const { req, update } = makeReq({ admins: [{ id: 1, role: 'admin' }, { id: 2, role: 'admin' }] })
    const beforeContext = req.context
    const data = await before({ data: {}, operation: 'create', req, context: beforeContext } as unknown as Args)
    expect(req.context).not.toBe(beforeContext)
    const afterContext = req.context
    const result = await after({ doc: { ...data, id: 2 }, operation: 'create', req, context: afterContext } as never)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ req, id: 2, data: { role: 'user' } }))
    expect((result as Record<string, unknown>).role).toBe('user')
    expect(afterContext).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
    expect(req.context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
  })

  it('does not carry the bootstrap marker into a deliberate second admin on the same request', async () => {
    const admins: Array<{ id: number; role: string }> = []
    const { req, count, find, update } = makeReq({ admins })
    const first = await before({ data: {}, operation: 'create', req, context: req.context } as unknown as Args)
    admins.push({ id: 1, role: (first as Record<string, string>).role })
    await after({ doc: admins[0], operation: 'create', req, context: req.context } as never)

    req.user = { id: 1, role: 'admin', collection: 'users' }
    count.mockImplementation(async ({ req: callReq }) => {
      localCall(callReq)
      return { totalDocs: admins.length }
    })
    const second = await before({ data: { role: 'admin' }, operation: 'create', req, context: req.context } as unknown as Args)
    admins.push({ id: 2, role: (second as Record<string, string>).role })
    const result = await after({ doc: admins[1], operation: 'create', req, context: req.context } as never)

    expect((result as Record<string, unknown>).role).toBe('admin')
    expect(find).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it.each(['find', 'update'] as const)('propagates %s failures after Payload clears the request transaction', async (method) => {
    const error = new Error(`${method} rolled back`)
    const { req } = makeReq({
      admins: [{ id: 1, role: 'admin' }, { id: 2, role: 'admin' }],
      transactionID: 'transaction-1',
      [method === 'find' ? 'findError' : 'updateError']: error,
    })
    await expect(after({ doc: { id: 2, role: 'admin' }, operation: 'create', req, context: { ...marked } } as never)).rejects.toBe(error)
    expect(req.transactionID).toBeUndefined()
  })

  it.each(['find', 'update'] as const)('warns and preserves the doc on %s failure without a transaction', async (method) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = new Error(`${method} failed`)
    const { req } = makeReq({
      admins: [{ id: 1, role: 'admin' }, { id: 2, role: 'admin' }],
      [method === 'find' ? 'findError' : 'updateError']: error,
    })
    const doc = { id: 2, role: 'admin' }
    const result = await after({ doc, operation: 'create', req, context: { ...marked } } as never)
    expect(result).toBe(doc)
    expect(warn).toHaveBeenCalledWith(expect.any(String), error)
    expect(req.context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
    warn.mockRestore()
  })

  it('consumes the marker without resolving if the document is no longer an admin', async () => {
    const { req, find, update } = makeReq({})
    const context = { ...marked }
    req.context = { ...marked }
    const doc = { id: 2, role: 'user' }
    expect(await after({ doc, operation: 'create', req, context } as never)).toBe(doc)
    expect(find).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
    expect(req.context).not.toHaveProperty('__betterAuthFirstUserAdminAssigned')
  })

  it('demotes a bootstrap admin that is not the canonical first', async () => {
    // Two admins exist; this doc (id 2, later createdAt) is not the first.
    const admins = [
      { id: 1, role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
      { id: 2, role: 'admin', createdAt: '2026-01-01T00:00:01Z' },
    ]
    const { req, find, update } = makeReq({ admins })
    const doc = { id: 2, role: 'admin', createdAt: '2026-01-01T00:00:01Z' }
    const result = await after({ doc, operation: 'create', req, context: { ...marked } } as never)
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ req }))
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 2, data: { role: 'user' }, req })
    )
    expect((result as Record<string, unknown>).role).toBe('user')
  })

  it('converges when the bootstrap admin role is stored as an array', async () => {
    const { req, find, update } = makeReq({ admins: [{ id: 0, role: ['reader'] }, { id: 1, role: ['admin'] }, { id: 2, role: ['admin'] }] })
    const doc = { id: 2, role: ['admin'] }
    const result = await after({ doc, operation: 'create', req, context: { ...marked } } as never)
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ req }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ req, id: 2, data: { role: ['user'] } }))
    expect((result as Record<string, unknown>).role).toEqual(['user'])
  })

  it('keeps the canonical first admin', async () => {
    const admins = [
      { id: 1, role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
      { id: 2, role: 'admin', createdAt: '2026-01-01T00:00:01Z' },
    ]
    const { req, update } = makeReq({ admins })
    const doc = { id: 1, role: 'admin', createdAt: '2026-01-01T00:00:00Z' }
    const result = await after({ doc, operation: 'create', req, context: { ...marked } } as never)
    expect(update).not.toHaveBeenCalled()
    expect((result as Record<string, unknown>).role).toBe('admin')
  })

  it('does nothing when the create was not a bootstrap admin (unmarked context)', async () => {
    const { req, update } = makeReq({ admins: [{ id: 1, role: 'admin' }, { id: 2, role: 'admin' }] })
    const doc = { id: 2, role: 'admin' }
    await after({ doc, operation: 'create', req, context: {} } as never)
    expect(update).not.toHaveBeenCalled()
  })

  it('does nothing when only one admin exists', async () => {
    const { req, update } = makeReq({ admins: [{ id: 1, role: 'admin' }] })
    const doc = { id: 1, role: 'admin' }
    await after({ doc, operation: 'create', req, context: { ...marked } } as never)
    expect(update).not.toHaveBeenCalled()
  })
})

describe('betterAuthCollections: firstUserAdmin-disabled security warning', () => {
  const baseConfig = (): Config =>
    ({ collections: [{ slug: 'users', fields: [] }] }) as unknown as Config

  it('warns that the role guard is off when firstUserAdmin is disabled', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    betterAuthCollections({ firstUserAdmin: false })(baseConfig())
    expect(
      warn.mock.calls.some((c) => String(c[0]).includes('firstUserAdmin is disabled')),
    ).toBe(true)
    warn.mockRestore()
  })

  it('does NOT emit that warning once acknowledgeRoleGuardDisabled is set', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    betterAuthCollections({ firstUserAdmin: false, acknowledgeRoleGuardDisabled: true })(baseConfig())
    expect(
      warn.mock.calls.some((c) => String(c[0]).includes('firstUserAdmin is disabled')),
    ).toBe(false)
    warn.mockRestore()
  })

  it('does NOT emit that warning when firstUserAdmin is left at its default', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    betterAuthCollections({})(baseConfig())
    expect(
      warn.mock.calls.some((c) => String(c[0]).includes('firstUserAdmin is disabled')),
    ).toBe(false)
    warn.mockRestore()
  })
})
