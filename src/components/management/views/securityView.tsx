import type { ReactNode } from 'react'
import type { AdminViewProps, Locale } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { SetStepNav } from '@payloadcms/ui'
import { getVisibleEntities } from '@payloadcms/ui/shared'
import { isSessionUser } from '../../../utils/credential.js'
import { space } from '../../theme.js'

type SignedInRequest = AdminViewProps['initPageResult']['req'] & {
  user: NonNullable<AdminViewProps['initPageResult']['req']['user']>
}

const page = { padding: space(2) }

/** The login page, with the way back to the view that `params` and `searchParams` belong to. */
export function loginUrlFor(
  config: { admin: { routes: { login: string } }; routes: { admin: string } },
  params: { segments?: string[] } | undefined,
  searchParams: Record<string, string | string[] | undefined> | undefined,
): string {
  const admin = config.routes.admin === '/' ? '' : config.routes.admin
  const query = new URLSearchParams(
    Object.entries(searchParams ?? {}).flatMap(([name, value]) => [value ?? []].flat().map((one) => [name, one])),
  ).toString()
  const view = `${admin}/${(params?.segments ?? []).map(encodeURIComponent).join('/')}${query && `?${query}`}`
  return `${admin}${config.admin.routes.login}?${new URLSearchParams({ redirect: view })}`
}

/** Leaves the page, on the server. Next.js and Payload 4 each have their own. */
export type Redirect = (url: string) => never

/**
 * Renders one of the security views in Payload's admin template.
 *
 * Payload shows custom views to anyone, signed in or not, and the template names your
 * collections. So signed-out visitors go to the login, and API keys and OAuth tokens are refused. Someone without access
 * to the admin panel gets the view without the template if it only manages their own
 * account (`ownAccount`), and is refused otherwise.
 */
export async function renderSecurityView(
  { initPageResult, params, searchParams }: AdminViewProps,
  DefaultTemplate: AdminTemplate,
  redirect: Redirect,
  content: (req: SignedInRequest) => ReactNode | Promise<ReactNode>,
  { title, ownAccount = false }: { title: string; ownAccount?: boolean },
) {
  const { permissions, req } = initPageResult
  const { payload, user } = req
  const canAccessAdmin = Boolean(permissions?.canAccessAdmin)

  if (!user) return redirect(loginUrlFor(payload.config, params ? await params : undefined, searchParams ? await searchParams : undefined))

  if (!isSessionUser(user) || !(canAccessAdmin || ownAccount)) {
    const { admin: { routes }, routes: { admin } } = payload.config
    return (
      <main style={page}>
        <p>{req.i18n.t('error:unauthorizedAdmin')}</p>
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
      <SetStepNav nav={[{ label: title }]} />
      {children}
    </DefaultTemplate>
  )
}
