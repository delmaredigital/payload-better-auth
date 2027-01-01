import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { organization } from 'better-auth/plugins'
import { expectTypeOf, it } from 'vitest'
import { payloadBetterAuth, type PayloadWithAuth } from '../../src/index.js'

it('preserves the organization API through auth and on the typed Payload instance', () => {
  const options = { plugins: [organization()] } satisfies BetterAuthOptions
  payloadBetterAuth({
    options,
    auth: configured => {
      const auth = betterAuth(configured)
      expectTypeOf(auth.api.createOrganization).not.toBeAny()
      expectTypeOf(auth.api.createOrganization).toBeFunction()
      expectTypeOf(configured.basePath).toBeString()
      return auth
    },
  })
  type API = PayloadWithAuth<typeof options>['betterAuth']['api']
  expectTypeOf<API['createOrganization']>().toBeFunction()
  expectTypeOf<API>().not.toHaveProperty('createApiKey')
})
