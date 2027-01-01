import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import type { BasePayload } from 'payload'
import type { PayloadWithAuth } from '../types/betterAuth.js'
import { getRoleField, hasAllRoles, hasAnyRole, normalizeRoles } from '../utils/access.js'
import { isApiKeyRequest, type RequestLike } from '../utils/apiKeyRequest.js'
import { withoutBannedSession } from '../utils/ban.js'
import { collectionSlug } from '../utils/collectionSlug.js'
import type { BetterAuthPluginAdminOptions } from './index.js'

type Auth = PayloadWithAuth['betterAuth']

export function refuse(status: number, message: string, code?: string): Response {
  return Response.json({ message, ...(code && { code }), error: message }, { status })
}

export function apiKeyRolePolicy(admin?: BetterAuthPluginAdminOptions) {
  return {
    apiKeyRole: admin?.apiKey?.requiredRole ?? admin?.login?.requiredRole ?? 'admin',
    apiKeyRequireAllRoles: admin?.apiKey?.requiredRole == null && admin?.login?.requireAllRoles === true &&
      Array.isArray(admin.login.requiredRole) && admin.login.requiredRole.length > 0,
  }
}

export function keyRestriction(viaKey: boolean | undefined, method: string, path: string) {
  if (viaKey && !(method === 'GET' && path === '/get-session')) {
    return refuse(403, 'Forbidden: API keys cannot be used here. Sign in instead.')
  }
}

export async function sessionHeaders(payload: BasePayload, auth: Auth, headers: Headers, path: string, viaKey?: boolean, request?: Request) {
  return viaKey || path === '/sign-out' ? headers : withoutBannedSession(payload, auth, headers, request)
}

export async function keyManager(payload: BasePayload, auth: Auth, headers: Headers, method: string, path: string, policy: ReturnType<typeof apiKeyRolePolicy>, request?: Request) {
  const manages = method === 'GET' && path.endsWith('/api-key/list') ||
    method === 'POST' && ['/api-key/create', '/api-key/update', '/api-key/delete'].some(op => path.endsWith(op))
  if (!manages) return
  // Only the endpoint's own refresh reaches the browser.
  const query = { disableCookieCache: true, disableRefresh: true } as const
  if (request && await isApiKeyRequest(auth, { path: '/get-session', method: 'GET', headers, request, query })) {
    return refuse(403, 'Forbidden: API keys cannot be used here. Sign in instead.')
  }
  const session = await auth.api.getSession({ headers, query, ...(request && { request, asResponse: false }) })
  if (!session?.user?.id) return refuse(401, 'Unauthorized')
  const collection = payload.config.custom?.betterAuth?.collectionSlugs?.user ??
    payload.config.collections.find(c => typeof c.auth === 'object' || c.auth === true)?.slug ?? collectionSlug(payload.config, 'user')
  const user = await payload.findByID({ collection, id: session.user.id, depth: 0, overrideAccess: true })
  const matches = policy.apiKeyRequireAllRoles ? hasAllRoles : hasAnyRole
  if (!matches(user, normalizeRoles(policy.apiKeyRole), getRoleField(payload.config))) {
    return refuse(403, 'Forbidden: insufficient permissions to manage API keys')
  }
  return session.user.id
}

const installed = new WeakSet<BetterAuthPlugin>()
export function handlesHttpRules(auth: Auth) {
  return auth.options?.plugins?.some(plugin => installed.has(plugin))
}

export function httpRules(payload: BasePayload, policy: ReturnType<typeof apiKeyRolePolicy>) {
  const auth = () => (payload as PayloadWithAuth).betterAuth
  const keyOnSessionRead = (request: Request) => isApiKeyRequest(auth(), {
    path: '/get-session', headers: request.headers, request, method: 'GET', query: { disableRefresh: true },
  })
  const plugin = {
    id: 'payload-http-rules',
    async onRequest(request, context) {
      const path = new URL(request.url).pathname.slice(new URL(context.baseURL).pathname.replace(/\/+$/, '').length).replace(/\/+$/, '')
      let filtered = request
      if (request.headers.has('cookie') || request.headers.has('authorization')) {
        const viaKey = await keyOnSessionRead(request)
        const headers = await sessionHeaders(payload, auth(), request.headers, path, viaKey, request)
        if (headers !== request.headers) filtered = new Request(request, { headers })
      }
      // Preserve the route's role refusal even when the router would reject
      // the origin or the body before running its middleware.
      const manager = await keyManager(payload, auth(), filtered.headers, filtered.method, path, policy, filtered)
      if (manager instanceof Response) {
        const body = filtered.body ? await filtered.clone().json().catch(() => undefined) : undefined
        const viaKey = await isApiKeyRequest(auth(), {
          headers: filtered.headers, path, request: filtered, body, query: Object.fromEntries(new URL(filtered.url).searchParams),
        })
        return { response: keyRestriction(viaKey, filtered.method, path) ?? manager }
      }
      if (filtered !== request) return { request: filtered }
    },
    // Router middleware sees the site's parsed body, query and route parameters,
    // and runs only for HTTP. A server-side getSession cannot re-enter it.
    middlewares: [{ path: '/**', middleware: createAuthMiddleware(async ctx => {
      const request = ctx.request!
      const path = ctx.path.replace(/\/+$/, '')
      const viaKey = await isApiKeyRequest(auth(), { ...ctx, path, headers: request.headers } as RequestLike)
      const blocked = keyRestriction(viaKey, request.method, path)
      if (blocked) return blocked
      // A path-dependent getter may identify a key only during the internal
      // session lookup. That lookup cannot vouch for a different HTTP identity.
      if (!viaKey && (request.headers.has('cookie') || request.headers.has('authorization')) && await keyOnSessionRead(request)) {
        return refuse(401, 'Unauthorized')
      }
    }) }],
  } satisfies BetterAuthPlugin
  installed.add(plugin)
  return plugin
}
