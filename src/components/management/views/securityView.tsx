import type { ReactNode } from 'react'
import type { AdminViewProps, Locale } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { getVisibleEntities } from '@payloadcms/ui/shared'
import { isSessionUser } from '../../../utils/credential.js'
import { space } from '../../theme.js'

type SignedInRequest = AdminViewProps['initPageResult']['req'] & {
  user: NonNullable<AdminViewProps['initPageResult']['req']['user']>
}

const page = { padding: space(2) }

/**
 * Renders one of the security views in Payload's admin template.
 *
 * Payload shows custom views to anyone, signed in or not, and the template names your
 * collections. So signed-out visitors, API keys and OAuth tokens are refused. Someone without access
 * to the admin panel gets the view without the template if it only manages their own
 * account (`ownAccount`), and is refused otherwise.
 */
export async function renderSecurityView(
  { initPageResult, params, searchParams }: AdminViewProps,
  DefaultTemplate: AdminTemplate,
  content: (req: SignedInRequest) => ReactNode | Promise<ReactNode>,
  { ownAccount = false } = {},
) {
  const { permissions, req } = initPageResult
  const { payload, user } = req
  const canAccessAdmin = Boolean(permissions?.canAccessAdmin)

  if (!user || !isSessionUser(user) || !(canAccessAdmin || ownAccount)) {
    const { admin: { routes }, routes: { admin } } = payload.config
    return (
      <main style={page}>
        <p>{req.i18n.t(user ? 'error:unauthorizedAdmin' : 'error:unauthorized')}</p>
        <a href={`${admin === '/' ? '' : admin}${routes.login}`}>{req.i18n.t('authentication:login')}</a>
      </main>
    )
  }

  const children = await content(req as SignedInRequest)
  if (!canAccessAdmin) return <main style={page}>{children}</main>

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={req.locale as Locale | undefined}
      // Promises since Next.js 15
      params={params ? await params : undefined}
      payload={payload}
      permissions={permissions}
      searchParams={searchParams ? await searchParams : undefined}
      user={user}
      visibleEntities={getVisibleEntities({ req })}
    >
      {children}
    </DefaultTemplate>
  )
}
