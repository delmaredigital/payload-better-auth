/** An app that signs people in through the site and calls its API for them: a normal OAuth client. */
import { createHash, randomBytes } from 'node:crypto'
import { oauthProvider } from '@better-auth/oauth-provider'
import { jwt } from 'better-auth/plugins'
import { ORIGIN, type Browser } from './site.js'

export const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'notes:read', 'notes:write', 'users:write']

/** What a site adds to be an OAuth provider whose tokens Payload's API accepts. */
export const oauthPlugins = () => [
  jwt(),
  oauthProvider({
    loginPage: '/login', consentPage: '/consent', scopes: SCOPES,
    // As in the docs: apps registered from now on may ask for tokens for this site.
    resources: [ORIGIN], clientRegistrationDefaultResources: [ORIGIN],
    silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
  }),
]

export async function registerApp(owner: Browser) {
  const redirect = 'https://app.example.test/callback'
  const { status, json: client } = await owner.fetch('/auth/oauth2/create-client', {
    body: { client_name: 'App', redirect_uris: [redirect], scope: SCOPES.join(' '), token_endpoint_auth_method: 'client_secret_post',
      grant_types: ['authorization_code', 'refresh_token', 'client_credentials'],
    },
  })
  if (status >= 300) throw new Error(`no client: ${status} ${JSON.stringify(client)}`)
  const credentials = { client_id: client.client_id as string, client_secret: client.client_secret as string }

  /** Ask this person for these scopes, have them agree, and trade the code for tokens. */
  const connect = async (person: Browser, scopes: string[]) => {
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      response_type: 'code', client_id: credentials.client_id, redirect_uri: redirect, scope: scopes.join(' '), state: 'state', resource: ORIGIN,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })
    const asked = await person.fetch(`/auth/oauth2/authorize?${query}`, { headers: { accept: 'application/json' } })
    const consentPage = new URL(asked.json?.url ?? asked.headers.get('location'), ORIGIN)
    if (consentPage.pathname !== '/consent') throw new Error(`no consent page: ${consentPage} ${JSON.stringify(asked.json)}`)
    const agreed = await person.fetch('/auth/oauth2/consent', { body: { accept: true, oauth_query: consentPage.search.slice(1) } })
    const code = new URL(agreed.json.url ?? agreed.json.redirect_uri).searchParams.get('code')!
    const { status, json } = await person.fetch('/auth/oauth2/token', {
      form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, resource: ORIGIN, ...credentials },
    })
    if (status !== 200) throw new Error(`no token: ${status} ${JSON.stringify(json)}`)
    return json as { access_token: string; refresh_token?: string; id_token?: string; scope: string }
  }
  return { credentials, connect }
}
