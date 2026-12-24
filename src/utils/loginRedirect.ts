/** The routes of the admin panel, as Payload's config names them. */
export interface AdminRoutes {
  /** `routes.admin` */
  admin: string
  /** `admin.routes.login`. Default: `/login` */
  login?: string
  /** `admin.routes.logout`. Default: `/logout` */
  logout?: string
}

/**
 * Where to go after signing in, from the `redirect` that Payload puts in the login URL.
 *
 * Anyone can send someone a login link, so only a page of this site's own admin panel is
 * accepted. The value is read the way a browser reads it, and what comes out of that is
 * returned, not the value itself: `/admin/..//evil.example` or `/\evil.example` would
 * otherwise pass for a path and lead to another site. Returns `null` for everything else.
 */
export function adminRedirect(value: string | null | undefined, routes: AdminRoutes, origin: string): string | null {
  // Browsers drop tabs and line breaks from a URL, and take a backslash for a slash
  // eslint-disable-next-line no-control-regex
  if (!value || !value.startsWith('/') || /[\\\u0000-\u0020\u007f]/.test(value)) return null

  let url: URL
  try {
    url = new URL(value, origin)
  } catch {
    return null
  }
  if (url.origin !== new URL(origin).origin || url.pathname.includes('//')) return null

  const admin = routes.admin.replace(/\/+$/, '')
  const isIn = (path: string) => url.pathname === path || url.pathname.startsWith(`${path}/`)
  if (!isIn(admin)) return null
  // Back to the login page would go round in circles, and logging out would undo the sign-in
  if (isIn(`${admin}${routes.login ?? '/login'}`) || isIn(`${admin}${routes.logout ?? '/logout'}`)) return null

  return `${url.pathname}${url.search}${url.hash}`
}
