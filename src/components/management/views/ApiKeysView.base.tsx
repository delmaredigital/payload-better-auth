import type { AdminViewProps, Locale } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { getVisibleEntities } from '@payloadcms/ui/shared'
import { ApiKeysManagementClient, type OrganizationOption } from '../ApiKeysManagementClient.js'
import { getApiKeyPermissionsConfig } from '../../../plugin/index.js'
import { isApiKeyUser } from '../../../utils/access.js'
import { generateCollectionPermissions } from '../../../utils/generatePermissions.js'

export type ApiKeysViewProps = AdminViewProps

/**
 * Fetch organizations the current user belongs to.
 * Returns an empty array if the members/organizations collections don't exist.
 */
async function getUserOrganizations(
  payload: AdminViewProps['initPageResult']['req']['payload'],
  userId: string | number
): Promise<OrganizationOption[]> {
  try {
    // Check if members and organizations collections exist
    const collectionSlugs = payload.config.collections.map((c) => c.slug)
    if (!collectionSlugs.includes('members') || !collectionSlugs.includes('organizations')) {
      return []
    }

    // Find all memberships for this user
    const memberships = await payload.find({
      collection: 'members',
      where: { user: { equals: userId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })

    if (memberships.docs.length === 0) return []

    // Fetch organization details
    const orgIds = memberships.docs.map((m) => (m as Record<string, unknown>).organization)
    const orgs = await payload.find({
      collection: 'organizations',
      where: { id: { in: orgIds } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })

    return orgs.docs.map((org) => ({
      id: (org as Record<string, unknown>).id as string | number,
      name: ((org as Record<string, unknown>).name as string) || String((org as Record<string, unknown>).id),
    }))
  } catch {
    // Collections might not exist or have different schemas — return empty
    return []
  }
}

/**
 * API Keys management view for Payload admin panel.
 * Server component that provides the admin layout.
 */
export async function renderApiKeysView(
  { initPageResult, params, searchParams }: ApiKeysViewProps,
  DefaultTemplate: AdminTemplate,
) {
  const { req } = initPageResult
  const { payload } = req

  // Payload shows custom views to anyone, signed in or not. This one names your
  // collections and the user's organizations, so it is for the admin panel's users.
  if (!req.user || isApiKeyUser(req.user) || !initPageResult.permissions?.canAccessAdmin) {
    const { admin: { routes }, routes: { admin } } = payload.config
    return (
      <main style={{ padding: 'var(--gutter-h, 2rem)' }}>
        <p>{req.i18n.t('error:unauthorizedAdmin')}</p>
        <a href={`${admin === '/' ? '' : admin}${routes.login}`}>{req.i18n.t('authentication:login')}</a>
      </main>
    )
  }

  // Await params/searchParams for Next.js 15+ compatibility
  const resolvedParams = params ? await params : undefined
  const resolvedSearchParams = searchParams ? await searchParams : undefined

  const visibleEntities = getVisibleEntities({ req })

  // Build permission definitions from collections. Pass the payload instance so
  // the config resolves per-instance (not the last-initialized plugin's).
  const permissionsConfig = getApiKeyPermissionsConfig(payload)
  const permissions = generateCollectionPermissions(
    payload.config.collections,
    permissionsConfig?.excludeCollections
  )

  // Fetch user's organizations if the organization plugin is in use
  const organizations = await getUserOrganizations(payload, req.user.id)

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={req.locale as Locale | undefined}
      params={resolvedParams}
      payload={payload}
      permissions={initPageResult.permissions}
      searchParams={resolvedSearchParams}
      user={req.user ?? undefined}
      visibleEntities={visibleEntities}
    >
      <ApiKeysManagementClient
        permissions={permissions}
        organizations={organizations}
      />
    </DefaultTemplate>
  )
}
