/**
 * An API key's row names an id, not whether that is a person or an organization. With
 * numbers for ids, the first of each is 1, so a wrong guess gives one the other's keys.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { getServerSession, requirePermission } from '../../src/index.js'
import { findApiKeyPlugin } from '../../src/utils/apiKeyRequest.js'
import { ownerOfKey, type OwnedKey } from '../../src/utils/keyOwner.js'
import { PASSWORD, startSite, type IDType } from './site.js'

const rateLimit = { enabled: false }
const CONFIGS = [{ configId: 'default', rateLimit }, { configId: 'partners', rateLimit }, { configId: 'teams', references: 'organization' as const, rateLimit }]

const sites: { payload: { destroy: () => Promise<void> } }[] = []
afterAll(() => Promise.all(sites.map(({ payload }) => payload.destroy())))

describe.each(['serial', 'uuid'] as IDType[])('whose API key it is, with %s ids', (idType) => {
  /** A person, an organization, and a key from each configuration. That of `gone` has been removed since. */
  const start = async (apiKeyConfigs: Parameters<typeof startSite>[1] extends infer O ? NonNullable<O>['apiKeyConfigs'] : never, configs: string[]) => {
    const site = await startSite(idType, { apiKeyConfigs })
    sites.push(site)
    const { payload } = site
    const owner = site.browser()
    const user = await owner.signUp('owner')
    const { json: org } = await owner.fetch('/auth/organization/create', { body: { name: 'Org', slug: 'org' } })
    expect(String(org.id) === String(user.id)).toBe(idType === 'serial')
    const api = payload.betterAuth.api as unknown as { createApiKey: (args: object) => Promise<{ id: string; key: string }> }
    const keys: Record<string, { row: OwnedKey; key: string }> = {}
    for (const configId of configs) {
      const { id, key } = await api.createApiKey({
        body: { name: configId, ...(configId !== 'gone' && { configId }), permissions: { notes: ['read'] }, userId: String(user.id), ...(configId === 'teams' && { organizationId: String(org.id) }) },
      })
      if (configId === 'gone') await payload.update({ collection: 'apikeys', id, data: { configId }, overrideAccess: true })
      keys[configId] = { key, row: await payload.findByID({ collection: 'apikeys', id, depth: 0, overrideAccess: true }) as OwnedKey }
    }
    const rows = () => payload.find({ collection: 'apikeys', depth: 0, sort: 'id', overrideAccess: true }).then(({ docs }) => docs)
    const deleteOwner = async () => {
      const { status, json } = await owner.fetch('/auth/delete-user', { body: { password: PASSWORD } })
      return { status, message: json?.message as string | undefined, keys: (await rows()).map((row) => (row as OwnedKey).configId).sort() }
    }
    return { site, payload, auth: payload.betterAuth as unknown, user, keys, rows, deleteOwner }
  }

  it('is a person, an organization, or unknown, and asking changes nothing', async () => {
    const { auth, keys, rows } = await start(CONFIGS, ['default', 'partners', 'teams', 'gone'])
    const before = await rows()
    const { default: ownDefault, partners, teams, gone } = keys
    const { plugin } = await findApiKeyPlugin(auth)
    const failing = (endpoint: string, error: unknown) => vi.spyOn(plugin!.endpoints!, endpoint).mockRejectedValueOnce(error)

    // Anything but a clear answer is unknown, and is asked again the next time.
    for (const error of [new Error('database'), { body: { code: 'RATE_LIMITED' } }, { body: { code: 'UNAUTHORIZED' } }, undefined]) {
      failing('createApiKey', error)
      expect(await ownerOfKey(auth, ownDefault.row)).toBe('unknown')
    }
    for (const { row } of [partners, teams]) {
      failing('updateApiKey', new Error('database'))
      expect(await ownerOfKey(auth, row)).toBe('unknown')
    }
    vi.restoreAllMocks()
    expect(await ownerOfKey(auth, ownDefault.row)).toBe('person')
    expect(await ownerOfKey(auth, { ...ownDefault.row, configId: null })).toBe('person')
    expect(await ownerOfKey(auth, partners.row)).toBe('person')
    expect(await ownerOfKey(auth, teams.row)).toBe('organization')
    expect(await ownerOfKey(auth, gone.row)).toBe('unknown')
    expect(await ownerOfKey(undefined, ownDefault.row)).toBe('unknown')
    expect(await ownerOfKey({ options: { plugins: [] } }, ownDefault.row)).toBe('unknown')

    // A clear answer is kept.
    failing('createApiKey', new Error('database'))
    expect(await ownerOfKey(auth, teams.row)).toBe('organization')
    vi.restoreAllMocks()
    expect(await rows()).toEqual(before)
  }, 60_000)

  it('gives an unknown key no rights, and the others what they had', async () => {
    const { payload, keys } = await start(CONFIGS, ['default', 'partners', 'teams', 'gone'])
    const may = (name: string) => {
      const headers = new Headers({ 'x-api-key': keys[name].key })
      return requirePermission('notes', 'read')({ req: { payload, headers, user: null } } as never)
    }
    expect([await may('default'), await may('partners'), await may('teams'), await may('gone')]).toEqual([true, true, true, false])
  }, 60_000)

  it('signs nobody in with an unknown key', async () => {
    const { site, payload, keys, user } = await start({ enableSessionForAPIKeys: true, rateLimit }, ['default', 'gone'])
    for (const [name, email] of [['default', user.email], ['gone', undefined]] as const) {
      const headers = { 'x-api-key': keys[name].key }
      expect((await payload.auth({ headers: new Headers(headers) })).user?.email, name).toBe(email)
      expect((await getServerSession(payload, new Headers(headers), { allowTokens: true }))?.user.email, name).toBe(email)
      expect((await site.browser().fetch('/auth/get-session', { headers })).json?.user.email, name).toBe(email)
      expect((await site.browser().fetch('/notes', { headers })).status, name).toBe(email ? 200 : 403)
    }
  }, 60_000)

  it("deletes a person's keys with them, whichever configuration they are from", async () => {
    const { deleteOwner } = await start(CONFIGS, ['default', 'partners'])
    expect(await deleteOwner()).toMatchObject({ status: 200, keys: [] })
  }, 60_000)

  it('asks before it deletes an unknown key that may be of an organization with the same id', async () => {
    const { deleteOwner } = await start(CONFIGS, ['default', 'gone'])
    const answer = await deleteOwner()
    if (idType === 'uuid') return expect(answer).toMatchObject({ status: 200, keys: [] })
    expect(answer).toMatchObject({ status: 409, keys: ['default', 'gone'] })
    expect(answer.message).toContain("organizationApiKeyConfigs: ['gone']")
  }, 60_000)
})
