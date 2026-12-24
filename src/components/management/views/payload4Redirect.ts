import type { AdminViewProps } from 'payload'
import type { Redirect } from './securityView.js'

/** Payload 4 brings the redirect of the framework it runs on along with the request. */
export function serverRedirect({ initPageResult: { req } }: AdminViewProps): Redirect {
  const { server } = req as unknown as { server: { redirect: Redirect } }
  return (url) => server.redirect(url)
}
