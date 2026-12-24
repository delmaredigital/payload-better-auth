/**
 * Generate permission definitions from Payload collections for the admin UI.
 */

import type { CollectionConfig } from 'payload'
import type { PermissionDefinition, ApiKeyPermissionsConfig } from '../types/apiKey.js'

/** Better Auth's own collections. No API key opens them, whatever its permissions say. */
const AUTH_COLLECTIONS = ['sessions', 'verifications', 'accounts', 'twoFactors', 'apikeys', 'passkeys']
const DEFAULT_EXCLUDED_COLLECTIONS = [
  ...AUTH_COLLECTIONS,
  // The same with `usePlural: false`, and names that sites have given the API key collection
  ...AUTH_COLLECTIONS.map((slug) => slug.slice(0, -1)),
  'apiKeys',
  'api-keys',
]

/** Left out unless the site has its own list: Better Auth's collections, Payload's, and those the admin panel hides. */
function isInternal({ slug, admin }: CollectionConfig): boolean {
  return DEFAULT_EXCLUDED_COLLECTIONS.includes(slug) || slug.startsWith('payload-') || admin?.hidden === true
}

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
