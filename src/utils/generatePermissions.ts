/**
 * Generate permission definitions from Payload collections for the admin UI.
 */

import type { CollectionConfig } from 'payload'
import type { PermissionDefinition, ApiKeyPermissionsConfig } from '../types/apiKey.js'

/** Better Auth's tables that no API key opens, whatever its permissions say. */
export const AUTH_MODELS = ['session', 'verification', 'account', 'twoFactor', 'apikey', 'passkey']

/** What sites call those that set up their collections without `betterAuthCollections()`. */
const USUAL_SLUGS = ['sessions', 'verifications', 'accounts', 'twoFactors', 'apikeys', 'apiKeys', 'api-keys', 'passkeys']

/** `betterAuthCollections()` notes here which table a collection is, since only it knows the slugs of a site. */
type Marked = { betterAuthModel?: string } | undefined
export const markWithModel = (collection: CollectionConfig, betterAuthModel: string): CollectionConfig =>
  ({ ...collection, custom: { ...collection.custom, betterAuthModel } })

/**
 * Convert slug to human-readable label.
 * e.g., 'blog-posts' -> 'Blog Posts'
 */
function slugToLabel(slug: string): string {
  return slug
    .split('-')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ')
}

/**
 * Generate permission definitions from Payload collections.
 * Returns a list of collections with their available actions (read/write)
 * for display in the API key management UI.
 */
export function generateCollectionPermissions(
  collections: CollectionConfig[],
  excludeCollections?: string[]
): PermissionDefinition[] {
  const modelOf = ({ custom }: CollectionConfig) => (custom as Marked)?.betterAuthModel
  const areMarked = collections.some(modelOf)
  // Left out unless the site has its own list: Better Auth's collections, Payload's, and those the admin panel hides
  const isInternal = (c: CollectionConfig) =>
    (areMarked ? AUTH_MODELS.includes(modelOf(c) ?? '') : USUAL_SLUGS.includes(c.slug)) ||
    c.slug.startsWith('payload-') ||
    c.admin?.hidden === true

  return collections
    .filter((c) => (excludeCollections ? !excludeCollections.includes(c.slug) : !isInternal(c)))
    .map((c) => ({
      slug: c.slug,
      label:
        (typeof c.labels?.plural === 'string' ? c.labels.plural : null) ??
        slugToLabel(c.slug) + 's',
      actions: ['read', 'write'],
    }))
}
