/**
 * Opt in with ATOMIC_PG_URL=postgres://postgres@localhost:55441/atomic_test
 * pnpm vitest run tests/adapter/atomicPostgres.int.test.ts
 * Uses a fresh schema, a real connection pool, real Payload sanitization/schema
 * push, and Better Auth's initialized adapter. No database calls are mocked.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { oauthProvider } from '@better-auth/oauth-provider'
import { betterAuth, getCurrentAdapter, type BetterAuthOptions } from 'better-auth'
import { buildConfig, getPayload, type BasePayload, type PayloadRequest } from 'payload'
import { jwt, organization, twoFactor } from 'better-auth/plugins'
import { symmetricEncrypt } from 'better-auth/crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { betterAuthCollections } from '../../src/adapter/collections.js'
import { payloadAdapter, type PayloadAdapterConfig } from '../../src/adapter/index.js'
import { createPostgresAtomic } from '../../src/adapter/atomic-postgres.js'

const pgURL = process.env.ATOMIC_PG_URL

describe.skipIf(!process.env.ATOMIC_PG_URL).each(['uuid', 'serial'] as const)('atomic writes against real Postgres (%s IDs)', (idType) => {
  const schemaName = `atomic_${randomUUID().replaceAll('-', '')}`
  let payload: BasePayload | undefined
  let adapter: Awaited<ReturnType<typeof initAdapter>>
  let local: Awaited<ReturnType<typeof initAdapter>>
  let userId: string
  const failingOrgSlugs = { same: randomUUID(), copied: randomUUID() }
  const nestedFailure = vi.fn()
  const memberLifecycle = vi.fn<(req: PayloadRequest) => Promise<void>>()
  const removed = vi.fn()
  const changed = vi.fn()
  let auth: ReturnType<typeof createAuth>
  const expiresAt = new Date('2099-01-01T00:00:00.000Z')
  const authOptions = {
    baseURL: 'http://localhost:3000',
    secret: 'atomic-integration-test-secret-at-least-32-characters',
    advanced: { database: { generateId: idType } },
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    session: { additionalFields: { count: { type: 'number', defaultValue: 0 } } },
    plugins: [organization(), jwt(), oauthProvider({ loginPage: '/login', consentPage: '/consent' }), twoFactor({
      accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 900 },
    })],
  } satisfies BetterAuthOptions

  function createAuth(atomicWrites?: NonNullable<PayloadAdapterConfig['adapterConfig']>['atomicWrites']) {
    return betterAuth({
      ...authOptions,
      database: payloadAdapter({ payloadClient: payload!, adapterConfig: { atomicWrites, enableDebugLogs: true } }),
    })
  }

  async function initAdapter(atomicWrites?: NonNullable<PayloadAdapterConfig['adapterConfig']>['atomicWrites']) {
    return (await createAuth(atomicWrites).$context).adapter
  }

  async function createCounter(count = 0) {
    return adapter.create<Record<string, unknown> & { id: string }>({ model: 'session', data: {
      userId, token: randomUUID(), expiresAt, count,
    } })
  }

  beforeAll(async () => {
    const config = await buildConfig({
      secret: 'atomic-payload-integration-secret',
      telemetry: false,
      admin: { user: 'admins', disable: true, importMap: { autoGenerate: false } },
      typescript: { autoGenerate: false },
      db: postgresAdapter({
        pool: { connectionString: pgURL, max: 25 },
        ...(idType === 'uuid' ? { idType: 'uuid' } : {}), schemaName, push: true,
      }),
      collections: [{ slug: 'admins', auth: true, fields: [] }],
      plugins: [betterAuthCollections({
        betterAuthOptions: authOptions, skipCollections: [], firstUserAdmin: false,
        acknowledgeRoleGuardDisabled: true,
        customizeCollection: (model, collection) => {
          if (model === 'member') return {
            ...collection,
            hooks: {
              ...collection.hooks,
              beforeDelete: [...(collection.hooks?.beforeDelete ?? []), ({ req }) => memberLifecycle(req)],
              beforeChange: [...(collection.hooks?.beforeChange ?? []), async ({ data, operation, req }) => {
                if (operation === 'update') await memberLifecycle(req)
                return data
              }],
            },
          }
          if (model !== 'organization') return collection
          return {
            ...collection,
            hooks: {
              ...collection.hooks,
              beforeChange: [
                ...(collection.hooks?.beforeChange ?? []),
                async ({ data, req }) => {
                  if (data.slug === failingOrgSlugs.same || data.slug === failingOrgSlugs.copied) {
                    const missing = idType === 'uuid' ? randomUUID() : -1
                    await req.payload.update({
                      collection: 'users', id: missing, data: { name: 'absent' }, overrideAccess: true,
                      req: data.slug === failingOrgSlugs.copied ? { ...req } : req,
                    }).catch(error => nestedFailure(data.slug, error))
                  }
                  return data
                },
              ],
              afterDelete: [...(collection.hooks?.afterDelete ?? []), ({ id }) => { removed(String(id)) }],
              afterChange: [...(collection.hooks?.afterChange ?? []), ({ doc, operation }) => { changed(String(doc.id), operation) }],
            },
          }
        },
      })],
    })
    payload = await getPayload({ config, key: schemaName, disableDBConnect: true })
    // Own the pool so teardown can close it. Payload 3.92's automatic connect
    // reserves an unreleased startup client; supplying its public pool avoids it.
    payload.db.pool = new payload.db.pg!.Pool(payload.db.poolOptions)
    await payload.db.connect!()
    auth = createAuth() // Leave the atomic policy at its default ('auto').
    adapter = (await auth.$context).adapter
    local = await initAdapter('never')
    const user = await adapter.create<{ id: string }>({ model: 'user', data: {
      name: 'Atomic test', email: `${randomUUID()}@example.test`, emailVerified: true,
    } })
    userId = user.id
  }, 120_000)

  afterEach(() => {
    memberLifecycle.mockReset()
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    if (!payload) return
    const pool = payload.db.pool
    try {
      // schemaName contains only our fixed prefix and a generated hex UUID.
      await pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    } finally {
      await payload.destroy()
      await pool.end()
    }
  }, 30_000)

  it.each([
    { mode: 'default', transaction: undefined, expectedMembers: 0 },
    { mode: 'disabled', transaction: false, expectedMembers: 1 },
  ])('restores a failed invitation to pending with $expectedMembers members ($mode transactions)', async ({ transaction, expectedMembers }) => {
    const email = `${randomUUID()}@example.test`
    let failSessionUpdate = true
    const failure = new Error('failed to set active organization')
    const org = await adapter.create<{ id: string }>({ model: 'organization', data: {
      name: 'Test organization', slug: randomUUID(), createdAt: new Date(),
    } })
    const inviteAuth = betterAuth({
      ...authOptions,
      database: payloadAdapter({ payloadClient: payload!, adapterConfig: { transaction } }),
      databaseHooks: { session: { update: { before: async (data) => {
        if (failSessionUpdate && 'activeOrganizationId' in data && data.activeOrganizationId === org.id) throw failure
      } } } },
    })
    const signup = await inviteAuth.api.signUpEmail({
      body: { email, name: 'Invitee', password: 'integration-password-123' }, returnHeaders: true,
    })
    const invitee = signup.response.user.id
    await adapter.update({ model: 'user', where: [{ field: 'id', value: invitee }], update: { emailVerified: true } })
    const headers = new Headers({ cookie: signup.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') })
    const invitation = await adapter.create<{ id: string }>({ model: 'invitation', data: {
      organizationId: org.id, inviterId: userId, email, role: 'member', status: 'pending', expiresAt, createdAt: new Date(),
    } })

    await expect(inviteAuth.api.acceptInvitation({ headers, body: { invitationId: invitation.id } })).rejects.toThrow(failure.message)
    expect(await adapter.findOne({ model: 'invitation', where: [{ field: 'id', value: invitation.id }] })).toMatchObject({ status: 'pending' })
    expect(await adapter.count({ model: 'member', where: [
      { field: 'organizationId', value: org.id }, { field: 'userId', value: invitee },
    ] })).toBe(expectedMembers)

    if (transaction !== false) {
      failSessionUpdate = false
      await inviteAuth.api.acceptInvitation({ headers, body: { invitationId: invitation.id } })
      expect(await adapter.findOne({ model: 'invitation', where: [{ field: 'id', value: invitation.id }] })).toMatchObject({ status: 'accepted' })
      expect(await adapter.count({ model: 'member', where: [
        { field: 'organizationId', value: org.id }, { field: 'userId', value: invitee },
      ] })).toBe(1)
    }
  })

  type Prepare = NonNullable<NonNullable<PayloadAdapterConfig['adapterConfig']>['beforeScopedMutation']>
  function withPreparation(beforeScopedMutation: Prepare) {
    return betterAuth({
      ...authOptions,
      database: payloadAdapter({ payloadClient: payload!, adapterConfig: { beforeScopedMutation } }),
    })
  }

  it.each(['delete', 'update', 'consumeOne'] as const)('prepares member %s before locking and passes the same request to its lifecycle', async method => {
    let prepared: PayloadRequest | undefined
    // A separate connection can take this lock only until the adapter locks the row.
    const probe = (id: string | number) => payload!.db.pool.query(
      `SELECT id FROM "${schemaName}".members WHERE id = $1 FOR UPDATE NOWAIT`, [id],
    )
    const memberAuth = withPreparation(async ({ operation, collection, id, req }) => {
      if (collection !== 'members') return
      expect(operation).toBe(method)
      expect(String(id)).toBe(member.id)
      expect(req.payload).toBe(payload)
      expect(req.transactionID).toBeTruthy()
      expect((await probe(id)).rowCount).toBe(1)
      prepared = req
    })
    const signup = await memberAuth.api.signUpEmail({
      body: { email: `${randomUUID()}@example.test`, name: 'Owner', password: 'integration-password-123' }, returnHeaders: true,
    })
    const headers = new Headers({ cookie: signup.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') })
    const org = await memberAuth.api.createOrganization({ headers, body: { name: 'Organization', slug: randomUUID() } })
    const member = await adapter.create<{ id: string }>({ model: 'member', data: {
      organizationId: org!.id, userId, role: 'member', createdAt: new Date(),
    } })
    memberLifecycle.mockImplementation(async req => {
      expect(prepared).toBeDefined()
      expect(req).toBe(prepared)
      await expect(probe(member.id)).rejects.toMatchObject({ code: '55P03' })
    })
    const where = [{ field: 'id', value: member.id }]
    const scopedAdapter = (await memberAuth.$context).adapter
    if (method === 'delete') {
      await memberAuth.api.removeMember({ headers, body: { organizationId: org!.id, memberIdOrEmail: member.id } })
    } else if (method === 'update') {
      await scopedAdapter.transaction(tx => tx.update({ model: 'member', where, update: { role: 'admin' } }))
    } else {
      await scopedAdapter.transaction(tx => tx.consumeOne({ model: 'member', where: [...where, { field: 'role', value: 'member' }] }))
    }
    expect(memberLifecycle).toHaveBeenCalledTimes(1)
    const remaining = await adapter.findOne({ model: 'member', where })
    if (method === 'update') expect(remaining).toMatchObject({ role: 'admin' })
    else expect(remaining).toBeNull()
  })

  it('prepares direct ID misses, skips absent consume candidates and leaves the transaction usable', async () => {
    const prepare = vi.fn<Prepare>()
    const scoped = (await withPreparation(prepare).$context).adapter
    const where = [{ field: 'id', value: idType === 'uuid' ? randomUUID() : '-1' }]
    await scoped.transaction(async tx => {
      expect(await tx.update({ model: 'member', where, update: { role: 'admin' } })).toBeNull()
      await tx.delete({ model: 'member', where })
      expect(await tx.consumeOne({ model: 'member', where })).toBeNull()
      expect(await tx.count({ model: 'member', where })).toBe(0)
    })
    expect(prepare.mock.calls.map(([args]) => args.operation)).toEqual(['update', 'delete'])
    expect(memberLifecycle).not.toHaveBeenCalled()
  })

  it('skips preparation for unscoped writes and single-statement SQL', async () => {
    const prepare = vi.fn<Prepare>()
    const scoped = (await withPreparation(prepare).$context).adapter
    const counter = await createCounter()
    const where = [{ field: 'id', value: counter.id }]
    await scoped.update({ model: 'session', where, update: { count: 1 } })
    expect(await scoped.transaction(tx => tx.consumeOne({ model: 'session', where }))).toMatchObject({ id: counter.id })
    expect(prepare).not.toHaveBeenCalled()
  })

  it('propagates a member lifecycle refusal after preparation and retains the row', async () => {
    const org = await adapter.create<{ id: string }>({ model: 'organization', data: {
      name: 'Protected', slug: randomUUID(), createdAt: new Date(),
    } })
    const member = await adapter.create<{ id: string }>({ model: 'member', data: {
      organizationId: org.id, userId, role: 'owner', createdAt: new Date(),
    } })
    const failure = new Error('Only owner')
    memberLifecycle.mockRejectedValueOnce(failure)
    const prepare = vi.fn<Prepare>()
    const scoped = (await withPreparation(prepare).$context).adapter
    const where = [{ field: 'id', value: member.id }]
    await expect(scoped.transaction(tx => tx.delete({ model: 'member', where }))).rejects.toBe(failure)
    expect(prepare).toHaveBeenCalledOnce()
    expect(await adapter.findOne({ model: 'member', where })).toMatchObject({ id: member.id })
  })

  it('rolls back earlier writes and skips the delete when preparation fails, even if caught', async () => {
    const failure = new Error('host lock failed')
    const scoped = (await withPreparation(async () => { throw failure }).$context).adapter
    const counter = await createCounter()
    const where = [{ field: 'id', value: counter.id }]
    const token = randomUUID()
    const remove = vi.spyOn(payload!, 'delete')
    await expect(scoped.transaction(async tx => {
      await tx.create({ model: 'session', data: { userId, token, expiresAt } })
      await expect(tx.delete({ model: 'session', where })).rejects.toBe(failure)
    })).rejects.toBe(failure)
    expect(remove).not.toHaveBeenCalled()
    expect(await adapter.count({ model: 'session', where })).toBe(1)
    expect(await adapter.count({ model: 'session', where: [{ field: 'token', value: token }] })).toBe(0)
  })

  it('increments and consumes rows created inside the sign-up transaction', async () => {
    let consumedID: string | undefined
    const signupAuth = betterAuth({
      ...authOptions,
      database: payloadAdapter({ payloadClient: payload! }),
      databaseHooks: { account: { create: { before: async (account, ctx) => {
        const tx = await getCurrentAdapter(ctx!.context.adapter)
        const row = await tx.create<{ id: string }>({ model: 'session', data: {
          userId: account.userId, token: randomUUID(), expiresAt, count: 4,
        } })
        const where = [{ field: 'id', value: row.id }]
        // A separate connection cannot see the newly inserted row.
        expect(await adapter.findOne({ model: 'session', where })).toBeNull()
        expect(await tx.incrementOne({ model: 'session', where, increment: { count: 1 } })).toMatchObject({ count: 5 })
        expect(await tx.consumeOne({ model: 'session', where })).toMatchObject({ count: 5 })
        consumedID = row.id
      } } } },
    })
    await signupAuth.api.signUpEmail({ body: {
      email: `${randomUUID()}@example.test`, password: 'integration-password-123', name: 'Transactional counter',
    } })
    expect(consumedID).toBeDefined()
    expect(await adapter.findOne({ model: 'session', where: [{ field: 'id', value: consumedID! }] })).toBeNull()
  }, 10_000)

  it.each(['same', 'copied'] as const)('blocks the enclosing write after a nested rollback on the %s req', async request => {
    const failingOrgSlug = failingOrgSlugs[request]
    await expect(adapter.transaction(tx => tx.create({ model: 'organization', data: {
      name: 'Rolled back', slug: failingOrgSlug, createdAt: new Date(),
    } }))).rejects.toThrow('Payload rolled back the transaction')
    expect(nestedFailure).toHaveBeenCalledWith(failingOrgSlug, expect.objectContaining({ status: 404 }))
    expect(await adapter.count({ model: 'organization', where: [{ field: 'slug', value: failingOrgSlug }] })).toBe(0)
  })

  it.each(['update', 'delete', 'consumeOne', 'changed predicate'] as const)('returns a clean miss for %s after a competing write commits', async method => {
    const model = 'organization'
    const org = await adapter.create<{ id: string }>({ model, data: {
      name: 'Contended', slug: randomUUID(), createdAt: new Date(),
    } })
    const where = [{ field: 'id', value: org.id }]
    let contender: Promise<unknown> | undefined
    try {
      await adapter.transaction(async winner => {
        await winner.update({ model, where, update: { name: 'Winner' } })
        if (method !== 'changed predicate') {
          expect(await winner.consumeOne({ model, where })).toMatchObject({ id: org.id, name: 'Winner' })
        }
        contender = local.transaction(async tx => {
          // READ COMMITTED can see the old row while the winner holds the lock.
          expect(await tx.findOne({ model, where })).toMatchObject({ name: 'Contended' })
          let result
          if (method === 'changed predicate') {
            result = await tx.consumeOne({ model, where: [...where, { field: 'name', value: 'Contended' }] })
          } else if (method === 'update') {
            result = await tx.update({ model, where, update: { name: 'Loser' } })
          } else {
            result = await tx[method]({ model, where })
          }
          expect(await tx.count({ model, where })).toBe(method === 'changed predicate' ? 1 : 0)
          return result
        })
        // Attach the handler now, also if the contender fails before blocking.
        void contender.catch(() => {})
        await vi.waitFor(async () => {
          const { rows } = await payload!.db.pool.query(
            'SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND position($1 in query) > 0 AND cardinality(pg_blocking_pids(pid)) > 0',
            [schemaName],
          )
          expect(rows.length).toBeGreaterThan(0)
        }, { timeout: 5000 })
      })
      expect(await contender).toBe(method === 'delete' ? undefined : null)
      expect(removed.mock.calls.filter(([id]) => id === org.id)).toHaveLength(method === 'changed predicate' ? 0 : 1)
      expect(changed.mock.calls.filter(([id, op]) => id === org.id && op === 'update')).toHaveLength(1)
    } finally {
      await contender?.catch(() => {})
    }
  }, 10_000)

  it('rejects a failure raised by Postgres at commit and discards the earlier write', async () => {
    const token = randomUUID()
    const begin = vi.spyOn(payload!.db, 'beginTransaction')
    let callbackFinished = false
    await expect(adapter.transaction(async tx => {
      await tx.create({ model: 'session', data: { userId, token, expiresAt } })
      const id = await begin.mock.results[0].value
      const db = payload!.db.sessions[id!].db
      await db.execute(sql`CREATE TEMP TABLE pba_commit_check
        (n integer UNIQUE DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`)
      // Both inserts succeed. Only the final COMMIT can raise the duplicate-key error.
      await db.execute(sql`INSERT INTO pba_commit_check VALUES (1), (1)`)
      callbackFinished = true
    })).rejects.toMatchObject({ cause: { code: '23505' } })
    expect(callbackFinished).toBe(true)
    expect(await adapter.count({ model: 'session', where: [{ field: 'token', value: token }] })).toBe(0)
  })

  it('preserves guarded SQL under competing transactions', async () => {
    const row = await createCounter()
    const where = [{ field: 'id', value: row.id }]
    await Promise.all(Array.from({ length: 8 }, () => adapter.transaction(tx =>
      tx.incrementOne({ model: 'session', where, increment: { count: 1 } }),
    )))
    const consumed = await Promise.all(Array.from({ length: 8 }, () => adapter.transaction(tx =>
      tx.consumeOne({ model: 'session', where }),
    )))
    expect(consumed.filter(Boolean)).toEqual([expect.objectContaining({ count: 8 })])
  }, 10_000)

  it('accumulates 20 parallel increments exactly under default auto', async () => {
    const row = await createCounter()
    const find = vi.spyOn(payload!, 'find')
    const findByID = vi.spyOn(payload!, 'findByID')
    const update = vi.spyOn(payload!, 'update')
    const results = await Promise.all(Array.from({ length: 20 }, () => adapter.incrementOne({
      model: 'session', where: [{ field: 'id', value: row.id }], increment: { count: 1 },
    })))
    expect(results.filter(Boolean)).toHaveLength(20)
    expect(find).not.toHaveBeenCalled()
    expect(findByID).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(await local.findOne({ model: 'session', where: [{ field: 'id', value: row.id }] })).toMatchObject({ count: 20 })
  })

  it('allows exactly one of 10 parallel consumers to remove a single-use verification', async () => {
    const row = await adapter.create<{ id: string }>({ model: 'verification', data: {
      identifier: randomUUID(), value: 'single-use', expiresAt,
    } })
    const remove = vi.spyOn(payload!, 'delete')
    const results = await Promise.all(Array.from({ length: 10 }, () => adapter.consumeOne({
      model: 'verification', where: [{ field: 'id', value: row.id }],
    })))
    expect(results.filter(result => result !== null)).toHaveLength(1)
    expect(results.filter(result => result === null)).toHaveLength(9)
    expect(remove).not.toHaveBeenCalled()
    expect(await local.findOne({ model: 'verification', where: [{ field: 'id', value: row.id }] })).toBeNull()
  })

  it('returns null without a write for a guard miss', async () => {
    const row = await createCounter(3)
    expect(await adapter.incrementOne({ model: 'session', where: [
      { field: 'id', value: row.id }, { field: 'count', operator: 'lt', value: 3 },
    ], increment: { count: 1 } })).toBeNull()
    expect(await local.findOne({ model: 'session', where: [{ field: 'id', value: row.id }] })).toEqual(row)
  })

  it('uses atomic auto on real oauthRefreshTokens despite the sanitized unique token hook', async () => {
    const tokenField = payload!.collections.oauthRefreshTokens.config.flattenedFields.find(field => field.name === 'token')!
    expect('hooks' in tokenField && tokenField.hooks?.beforeDuplicate?.length).toBeGreaterThan(0)
    const clientId = randomUUID()
    await adapter.create({ model: 'oauthClient', data: { clientId, redirectUris: ['http://localhost/callback'] } })
    const row = await adapter.create<{ id: string }>({ model: 'oauthRefreshToken', data: {
      token: randomUUID(), clientId, userId, expiresAt, scopes: ['openid'], revoked: null,
    } })
    const update = vi.spyOn(payload!, 'update')
    const revoked = new Date()
    const results = await Promise.all(Array.from({ length: 10 }, () => adapter.incrementOne({
      model: 'oauthRefreshToken', where: [{ field: 'id', value: row.id }, { field: 'revoked', value: null }],
      increment: {}, set: { revoked },
    })))
    expect(results.filter(result => result !== null)).toHaveLength(1)
    expect(results.filter(result => result === null)).toHaveLength(9)
    expect(update).not.toHaveBeenCalled()
    expect(await local.findOne({ model: 'oauthRefreshToken', where: [{ field: 'id', value: row.id }] })).toMatchObject({ revoked })
  })

  it('switches the same counter to the Local API in never mode', async () => {
    const row = await createCounter()
    const update = vi.spyOn(payload!, 'update')
    expect(await adapter.incrementOne({ model: 'session', where: [{ field: 'id', value: row.id }], increment: { count: 1 } })).toMatchObject({ count: 1 })
    expect(update).not.toHaveBeenCalled()
    expect(await local.incrementOne({ model: 'session', where: [{ field: 'id', value: row.id }], increment: { count: 1 } })).toMatchObject({ count: 2 })
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('returns null for malformed primary/relationship IDs without writes or Local API fallback', async () => {
    const row = await createCounter(3)
    const update = vi.spyOn(payload!, 'update')
    const remove = vi.spyOn(payload!, 'delete')
    for (const field of ['id', 'userId']) {
      const where = [{ field, value: 'not-an-id' }]
      expect(await adapter.incrementOne({ model: 'session', where, increment: { count: 1 } })).toBeNull()
      expect(await adapter.consumeOne({ model: 'session', where })).toBeNull()
    }
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(await local.findOne({ model: 'session', where: [{ field: 'id', value: row.id }] })).toEqual(row)
  })

  it('locks an account for 900 seconds after 10 parallel wrong TOTP codes through Better Auth', async () => {
    const email = `${randomUUID()}@example.test`
    const password = 'Atomic-integration-password-123!'
    const signup = await auth.api.signUpEmail({ body: { email, password, name: 'TOTP lockout' } })
    const context = await auth.$context
    const factor = await adapter.create<{ id: string }>({ model: 'twoFactor', data: {
      userId: signup.user.id, verified: true,
      secret: await symmetricEncrypt({ key: context.secretConfig, data: 'atomic-totp-test-secret-32-characters' }),
      backupCodes: '[]', failedVerificationCount: 0, lockedUntil: null,
    } })
    await adapter.update({ model: 'user', where: [{ field: 'id', value: signup.user.id }], update: { twoFactorEnabled: true } })
    // Each login gets its own challenge/attempt token. Sharing a challenge would
    // test challenge consumption (only one winner), not the account counter.
    const challenges = await Promise.all(Array.from({ length: 10 }, async () => {
      const response = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
      expect(response.response).toMatchObject({ twoFactorRedirect: true })
      return new Headers({ cookie: response.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') })
    }))
    const update = vi.spyOn(payload!, 'update')
    const start = Date.now()
    const failures = await Promise.all(challenges.map(headers => auth.api.verifyTOTP({
      // Seven digits cannot match a six-digit TOTP; the endpoint accepts a string.
      headers, body: { code: '0000000' }, asResponse: true,
    })))
    for (const response of failures) {
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ code: 'INVALID_CODE' })
    }
    expect(update).not.toHaveBeenCalled()
    const stored = await payload!.findByID({ collection: 'twoFactors', id: factor.id, depth: 0, overrideAccess: true })
    expect(stored.failedVerificationCount).toBe(10)
    const lockedUntil = new Date(stored.lockedUntil as string).getTime()
    expect(lockedUntil).toBeGreaterThanOrEqual(start + 900_000)
    expect(lockedUntil).toBeLessThanOrEqual(Date.now() + 900_000)
    const locked = await auth.api.verifyTOTP({ headers: challenges[0], body: { code: '0000000' }, asResponse: true })
    expect(locked.status).toBe(429)
    expect(await locked.json()).toMatchObject({ code: 'ACCOUNT_TEMPORARILY_LOCKED' })
  }, 60_000)

  it('returns the same dates, relationship ids, numbers and keys as Local API reads', async () => {
    const row = await createCounter()
    const atomic = createPostgresAtomic()
    const returned = await atomic({ payload: payload!, collection: 'sessions',
      where: [{ field: 'id', value: row.id }], increment: { count: 1 } })
    const found = await payload!.findByID({ collection: 'sessions', id: row.id, depth: 0, overrideAccess: true })
    expect(returned).toEqual(found)
    expect(returned).toMatchObject({ count: 1, user: idType === 'serial' ? Number(userId) : userId, expiresAt: expiresAt.toISOString() })
    expect(typeof returned!.createdAt).toBe('string')
    expect(typeof returned!.updatedAt).toBe('string')
    const transformed = await adapter.incrementOne({ model: 'session', where: [{ field: 'id', value: row.id }], increment: { count: 1 } })
    expect(transformed).toEqual(await local.findOne({ model: 'session', where: [{ field: 'id', value: row.id }] }))
    expect(transformed).toMatchObject({ count: 2, userId, expiresAt })
  })
})
