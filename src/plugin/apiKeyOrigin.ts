import { originCheckMiddleware } from 'better-auth/api'
import { betterAuth } from 'better-auth/minimal'
import type { PayloadWithAuth } from '../types/betterAuth.js'

type Auth = PayloadWithAuth['betterAuth']
const checks = new WeakMap<Auth, ReturnType<typeof betterAuth>['handler']>()

/** Better Auth resolves the base URL and trusted origins for each HTTP request.
 * Its startup context can contain different origins, especially on multi-host sites. */
export async function checkApiKeyOrigin(auth: Auth, request: Request): Promise<Response> {
  const { options, secret } = await auth.$context
  let check = checks.get(auth)
  if (!check) {
    // An origin-only handler gets that request context without dispatching a
    // second key creation or changing the site's server-API rate-limit policy.
    check = betterAuth({
      secret,
      // The context normalizes a static baseURL to its origin, dropping a custom mount path.
      baseURL: auth.options.baseURL ?? options.baseURL,
      basePath: options.basePath,
      disabledPaths: options.disabledPaths,
      logger: options.logger,
      trustedOrigins: options.trustedOrigins,
      advanced: {
        disableCSRFCheck: options.advanced?.disableCSRFCheck,
        disableOriginCheck: options.advanced?.disableOriginCheck,
        trustedProxyHeaders: options.advanced?.trustedProxyHeaders,
      },
      rateLimit: { enabled: false },
      telemetry: { enabled: false },
      plugins: [{
        id: 'payload-api-key-origin',
        onRequest: async (request, context) => {
          const input = {
            context, request, headers: request.headers, method: request.method,
            query: Object.fromEntries(new URL(request.url).searchParams),
            body: await request.clone().json(),
          }
          await originCheckMiddleware(input)
          return { response: new Response(null, { status: 204 }) }
        },
      }],
    }).handler
    checks.set(auth, check)
  }
  return check(request)
}
