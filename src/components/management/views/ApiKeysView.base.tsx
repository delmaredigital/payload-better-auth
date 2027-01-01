import type { AdminViewProps } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { ApiKeysManagementClient, type OrganizationOption } from '../ApiKeysManagementClient.js'
import { getApiKeyPermissionsConfig } from '../../../plugin/index.js'
import { collectionSlug } from '../../../utils/collectionSlug.js'
import { generateCollectionPermissions } from '../../../utils/generatePermissions.js'
import { renderSecurityView, type Redirect } from './securityView.js'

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
    const members = collectionSlug(payload.config, 'member')
    const organizations = collectionSlug(payload.config, 'organization')
    if (!collectionSlugs.includes(members) || !collectionSlugs.includes(organizations)) {
      return []
    }

    // Find all memberships for this user
    const memberships = await payload.find({
      collection: members,
      where: { user: { equals: userId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })

    if (memberships.docs.length === 0) return []

    // Fetch organization details
    const orgIds = memberships.docs.map((m) => (m as Record<string, unknown>).organization)
    const orgs = await payload.find({
      collection: organizations,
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
 * API keys management view for Payload's admin panel. It names your collections and the
 * user's organizations, so it is only for people with access to the admin panel.
 */
export async function renderApiKeysView(props: ApiKeysViewProps, DefaultTemplate: AdminTemplate, redirect: Redirect) {
  return renderSecurityView(props, DefaultTemplate, redirect, async ({ payload, user }) => (
    <ApiKeysManagementClient
      // Pass the payload instance so the config resolves per-instance (not the
      // last-initialized plugin's).
      permissions={generateCollectionPermissions(
        payload.config.collections,
        getApiKeyPermissionsConfig(payload)?.excludeCollections
      )}
      organizations={await getUserOrganizations(payload, user.id)}
    />
  ), { title: 'API Keys' })
}
