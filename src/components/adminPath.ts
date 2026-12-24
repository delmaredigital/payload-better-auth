/** A page of the admin panel. With the panel at `/`, plain joining gives `//login`, which is another site. */
export function adminPath(adminRoute: string, path: `/${string}`): string {
  return `${adminRoute.replace(/\/+$/, '')}${path}`
}
