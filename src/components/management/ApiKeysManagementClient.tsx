'use client'

import { Fragment, useState, useEffect, useId, useRef, type CSSProperties, type FormEvent } from 'react'
import { createAuthClient } from 'better-auth/react'
import { useAuthClientBaseURL } from '../useAuthMountPath.js'
import type { PermissionDefinition } from '../../types/apiKey.js'
import { CopyButton } from '../parts/CopyButton.js'
import { useDeleteDialog } from '../parts/DeleteDialog.js'
import { ListPlaceholder } from '../parts/ListPlaceholder.js'
import { color, font, radius, space } from '../theme.js'
import { KeyPermissions } from './KeyPermissions.js'

type ApiKey = {
  id: string
  name: string | null
  start?: string | null
  startsWith?: string
  createdAt: Date
  expiresAt?: Date | null
  lastUsedAt?: Date | null
  /** BA-native permissions: { resource: ['read', 'write'] } */
  permissions?: Record<string, string[]> | null
  /** Metadata (may include organizationId) */
  metadata?: Record<string, unknown> | null
}

/** Days until a new key stops working. */
const LIFETIMES = [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['', 'Never']] as const

const labelStyle: CSSProperties = { display: 'block', color: color.text, fontSize: font.small, marginBottom: space(0.25) }
const inputStyle: CSSProperties = {
  width: '100%',
  padding: space(0.5),
  background: color.inputBg,
  border: `1px solid ${color.inputBorder}`,
  borderRadius: radius.small,
  color: color.text,
  boxSizing: 'border-box',
}
const primaryButton: CSSProperties = {
  padding: `${space(0.5)} ${space(1)}`,
  background: color.inverse,
  border: 'none',
  borderRadius: radius.small,
  color: color.onInverse,
  fontSize: font.small,
  cursor: 'pointer',
}
const secondaryButton: CSSProperties = {
  ...primaryButton,
  background: 'transparent',
  border: `1px solid ${color.border[200]}`,
  color: color.text,
}
const errorStyle: CSSProperties = {
  color: color.danger,
  marginBottom: space(),
  fontSize: font.small,
  padding: space(0.75),
  background: color.dangerBg,
  borderRadius: radius.small,
  border: `1px solid ${color.dangerBorder}`,
}
const permissionRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 60px 60px',
  gap: space(0.5),
  padding: `${space(0.5)} ${space(0.75)}`,
  borderBottom: `1px solid ${color.border[100]}`,
  alignItems: 'center',
  fontSize: font.small,
  color: color.text,
}

function formatDate(date: Date | string) {
  return new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' })
}

/** Organization option for the org selector */
export type OrganizationOption = {
  id: string | number
  name: string
}

export type ApiKeysManagementClientProps = {
  /** Optional pre-configured auth client with apiKey plugin */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  authClient?: any
  /** Page title. Default: 'API Keys' */
  title?: string
  /** Available permission definitions (collections + actions). Auto-generated if not provided. */
  permissions?: PermissionDefinition[]
  /**
   * Available organizations for scoping API keys.
   * When provided, shows an organization selector in the creation form.
   * Each key can be optionally bound to one organization.
   */
  organizations?: OrganizationOption[]
}

/**
 * Client component for API keys management.
 * Lists, creates, and deletes API keys with permission selection (read/write per collection).
 */
export function ApiKeysManagementClient({
  authClient: providedClient,
  title = 'API Keys',
  permissions = [],
  organizations = [],
}: ApiKeysManagementClientProps = {}) {
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [newKeyName, setNewKeyName] = useState('')
  const [newKeyExpiry, setNewKeyExpiry] = useState('')
  // Selected permissions: { posts: ['read', 'write'], pages: ['read'] }
  const [selectedPermissions, setSelectedPermissions] = useState<Record<string, string[]>>({})
  const [newKey, setNewKey] = useState<{ name: string; key: string } | null>(null)
  const [selectedOrganizationId, setSelectedOrganizationId] = useState<string>('')

  const hasPermissions = permissions.length > 0
  const hasOrganizations = organizations.length > 0

  const id = useId()
  const authBaseURL = useAuthClientBaseURL()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const clientRef = useRef<any>(null)
  const getClient = async () => {
    if (providedClient) return providedClient
    if (clientRef.current) return clientRef.current
    const { apiKeyClient } = await import('@better-auth/api-key/client')
    clientRef.current = createAuthClient({
      ...(authBaseURL ? { baseURL: authBaseURL } : {}),
      plugins: [apiKeyClient()],
    })
    return clientRef.current
  }

  /** Turn an action on or off for these collections. Writing needs reading, so the two go together. */
  function setAction(slugs: string[], action: 'read' | 'write', on: boolean) {
    setSelectedPermissions((prev) => {
      const next = { ...prev }
      for (const slug of slugs) {
        const current = next[slug] ?? []
        const actions = on
          ? [...new Set([...current, 'read', action])]
          : action === 'read' ? [] : current.filter((a) => a !== action)
        if (actions.length > 0) next[slug] = actions
        else delete next[slug]
      }
      return next
    })
  }

  const has = (slug: string, action: string) => (selectedPermissions[slug] ?? []).includes(action)
  const nothingSelected = Object.keys(selectedPermissions).length === 0

  useEffect(() => {
    let ignore = false
    fetchApiKeys(() => !ignore)
    return () => {
      ignore = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // `isActive` guards against setState after unmount and StrictMode double-fetch.
  // Defaults to always-active for the post-mutation re-fetches, which run while
  // the component is mounted.
  async function fetchApiKeys(isActive: () => boolean = () => true) {
    setLoading(true)
    setError(null)

    try {
      const client = await getClient()
      const result = await client.apiKey.list()
      if (!isActive()) return

      if (result.error) {
        setError(result.error.message ?? 'Failed to load API keys')
      } else {
        const data = result.data as unknown as { apiKeys: ApiKey[] } | ApiKey[]
        setApiKeys(Array.isArray(data) ? data : data.apiKeys ?? [])
      }
    } catch {
      if (isActive()) setError('Failed to load API keys')
    } finally {
      if (isActive()) setLoading(false)
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setCreating(true)
    setFormError(null)

    try {
      const client = await getClient()
      const createOptions: {
        name: string
        expiresIn?: number
        permissions?: Record<string, string[]>
        organizationId?: string | number
      } = { name: newKeyName }

      if (newKeyExpiry) {
        createOptions.expiresIn = parseInt(newKeyExpiry) * 24 * 60 * 60
      }

      // Send permissions directly in BA's native format
      if (hasPermissions && !nothingSelected) {
        createOptions.permissions = selectedPermissions
      }

      // Bind to organization if selected
      if (selectedOrganizationId) {
        createOptions.organizationId = selectedOrganizationId
      }

      const result = await client.apiKey.create(createOptions)

      if (result.error) {
        setFormError(
          result.error.code === 'INVALID_NAME_LENGTH'
            ? 'This name is too long. Use a shorter one.'
            : (result.error.message ?? 'Failed to create API key')
        )
      } else if (result.data) {
        setNewKey({ name: newKeyName, key: result.data.key })
        closeForm()
        fetchApiKeys()
      }
    } catch {
      setFormError('Failed to create API key')
    } finally {
      setCreating(false)
    }
  }

  function closeForm() {
    setShowCreateForm(false)
    setFormError(null)
    setNewKeyName('')
    setNewKeyExpiry('')
    setSelectedPermissions({})
    setSelectedOrganizationId('')
  }

  const { ask: askToDelete, dialog: deleteDialog } = useDeleteDialog<ApiKey>({
    fallbackName: 'this API key',
    body: 'Anything that uses it stops working.',
    onDelete: async (key) => {
      setError(null)
      try {
        const client = await getClient()
        const result = await client.apiKey.delete({ keyId: key.id })
        if (result.error) {
          setError(result.error.message ?? 'Failed to delete API key')
        } else {
          setApiKeys((prev) => prev.filter((k) => k.id !== key.id))
        }
      } catch {
        setError('Failed to delete API key')
      }
    },
  })

  const organizationName = (organizationId: unknown) =>
    organizations.find((o) => String(o.id) === String(organizationId))?.name ?? String(organizationId)

  return (
    <div style={{ maxWidth: '900px', margin: '0 auto', padding: space(2) }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          minHeight: '38px',
          marginBottom: space(2),
        }}
      >
        <h1 style={{ color: color.text, fontSize: font.h2, lineHeight: 1.25, fontWeight: 600, margin: 0 }}>
          {title}
        </h1>
        {!showCreateForm && !newKey && (
          <button type="button" onClick={() => setShowCreateForm(true)} style={primaryButton}>
            Create API Key
          </button>
        )}
      </div>

      {error && <div role="alert" style={errorStyle}>{error}</div>}

      {newKey && (
        <div
          style={{
            marginBottom: space(1.5),
            padding: space(1),
            background: color.successBg,
            borderRadius: radius.medium,
            border: `1px solid ${color.successBorder}`,
            color: color.text,
            fontSize: font.small,
          }}
        >
          <div style={{ color: color.successStrong, fontSize: font.base, fontWeight: 500 }}>
            Key for &quot;{newKey.name}&quot;
          </div>
          <p style={{ margin: `${space(0.25)} 0 ${space(0.5)}` }}>Copy it now. You won&apos;t see it again.</p>
          <code
            style={{
              display: 'block',
              padding: space(0.5),
              background: color.surfaceRaised[100],
              borderRadius: radius.small,
              fontFamily: 'monospace',
              overflowWrap: 'anywhere',
            }}
          >
            {newKey.key}
          </code>
          <div style={{ display: 'flex', gap: space(0.5), marginTop: space(0.5) }}>
            <CopyButton text={newKey.key} style={primaryButton} />
            <button type="button" onClick={() => setNewKey(null)} style={secondaryButton}>
              Done
            </button>
          </div>
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={handleCreate}
          aria-label="Create API key"
          style={{
            marginBottom: space(1.5),
            padding: space(1.5),
            background: color.surface,
            borderRadius: radius.medium,
            border: `1px solid ${color.border[100]}`,
          }}
        >
          <div style={{ marginBottom: space() }}>
            <label htmlFor={`${id}name`} style={labelStyle}>Name</label>
            <input
              id={`${id}name`}
              type="text"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              required
              autoFocus
              placeholder="What will use this key?"
              style={inputStyle}
            />
          </div>
          <div style={{ marginBottom: space() }}>
            <label htmlFor={`${id}expiry`} style={labelStyle}>Expires after</label>
            <select id={`${id}expiry`} value={newKeyExpiry} onChange={(e) => setNewKeyExpiry(e.target.value)} style={inputStyle}>
              {LIFETIMES.map(([days, label]) => <option key={days} value={days}>{label}</option>)}
            </select>
          </div>

          {/* Organization selector — bind key to a specific org */}
          {hasOrganizations && (
            <div style={{ marginBottom: space() }}>
              <label htmlFor={`${id}organization`} style={labelStyle}>Organization</label>
              <select
                id={`${id}organization`}
                value={selectedOrganizationId}
                onChange={(e) => setSelectedOrganizationId(e.target.value)}
                style={inputStyle}
              >
                <option value="">None</option>
                {organizations.map((org) => (
                  <option key={String(org.id)} value={String(org.id)}>
                    {org.name}
                  </option>
                ))}
              </select>
              <div style={{ marginTop: space(0.25), fontSize: font.small, color: color.textMuted[600] }}>
                {selectedOrganizationId
                  ? "The key only reaches this organization's data."
                  : "The key does not reach any organization's data."}
              </div>
            </div>
          )}

          {/* Permission selection — read/write per collection */}
          {hasPermissions && (
            <div role="group" aria-label="Permissions" style={{ marginBottom: space() }}>
              <div style={labelStyle}>Permissions</div>
              <div
                style={{
                  background: color.inputBg,
                  border: `1px solid ${color.inputBorder}`,
                  borderRadius: radius.small,
                  maxHeight: '400px',
                  overflowY: 'auto',
                }}
              >
                <div style={{ ...permissionRow, position: 'sticky', top: 0, background: color.surfaceRaised[100], fontWeight: 600 }}>
                  <span>All</span>
                  {(['read', 'write'] as const).map((action) => {
                    const slugs = permissions.map((p) => p.slug)
                    const count = slugs.filter((slug) => has(slug, action)).length
                    return (
                      <label key={action} style={{ display: 'grid', justifyItems: 'center', gap: '2px', cursor: 'pointer' }}>
                        {action === 'read' ? 'Read' : 'Write'}
                        <input
                          type="checkbox"
                          aria-label={action === 'read' ? 'Read everything' : 'Write everything'}
                          checked={count === slugs.length}
                          ref={(input) => {
                            if (input) input.indeterminate = count > 0 && count < slugs.length
                          }}
                          onChange={() => setAction(slugs, action, count < slugs.length)}
                        />
                      </label>
                    )
                  })}
                </div>

                {permissions.map((perm) => (
                  <div key={perm.slug} style={permissionRow}>
                    <span>{perm.label}</span>
                    {(['read', 'write'] as const).map((action) => (
                      <label key={action} style={{ display: 'flex', justifyContent: 'center', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          aria-label={`${action === 'read' ? 'Read' : 'Write'} ${perm.label}`}
                          checked={has(perm.slug, action)}
                          onChange={() => setAction([perm.slug], action, !has(perm.slug, action))}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              {/* Always takes its line */}
              <div style={{ marginTop: space(0.5), minHeight: '1.5em', fontSize: font.small, color: color.warning }}>
                {nothingSelected && 'Without permissions the key has no access.'}
              </div>
            </div>
          )}

          {formError && <div role="alert" style={errorStyle}>{formError}</div>}
          <div style={{ display: 'flex', gap: space(0.5) }}>
            <button
              type="submit"
              disabled={creating}
              style={{ ...primaryButton, cursor: creating ? 'not-allowed' : 'pointer', opacity: creating ? 0.7 : 1 }}
            >
              {creating ? 'Creating...' : 'Create'}
            </button>
            <button type="button" onClick={closeForm} style={secondaryButton}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {apiKeys.length > 0 ? (
        <div
          style={{
            background: color.surface,
            borderRadius: radius.medium,
            overflow: 'hidden',
            border: `1px solid ${color.border[100]}`,
          }}
        >
          {apiKeys.map((key, index) => (
            <div
              key={key.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: space(),
                padding: space(1),
                borderTop: index > 0 ? `1px solid ${color.border[100]}` : 'none',
              }}
            >
              <div style={{ flex: 1, minWidth: 0, color: color.textMuted[600], fontSize: font.small }}>
                <div style={{ color: color.text, fontSize: font.base, fontWeight: 500, overflowWrap: 'anywhere' }}>
                  {key.name}
                </div>
                <div>
                  {[
                    (key.start || key.startsWith) && <code>{key.start || key.startsWith}...</code>,
                    `Created ${formatDate(key.createdAt)}`,
                    !key.expiresAt
                      ? 'Never expires'
                      : new Date(key.expiresAt) < new Date()
                      ? <span style={{ color: color.danger }}>Expired {formatDate(key.expiresAt)}</span>
                      : `Expires ${formatDate(key.expiresAt)}`,
                    key.lastUsedAt && `Last used ${formatDate(key.lastUsedAt)}`,
                  ].filter(Boolean).map((part, i) => <Fragment key={i}>{i > 0 && ' • '}<span>{part}</span></Fragment>)}
                </div>
                {Boolean(key.metadata?.organizationId) && (
                  <div>Organization: {organizationName(key.metadata?.organizationId)}</div>
                )}
                <KeyPermissions permissions={key.permissions} definitions={permissions} />
              </div>

              <button
                type="button"
                aria-label={`Delete ${key.name ?? 'API key'}`}
                onClick={() => askToDelete(key)}
                style={{ ...secondaryButton, border: `1px solid ${color.dangerBorderStrong}`, color: color.danger }}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      ) : loading ? (
        <ListPlaceholder label="Loading API keys" />
      ) : (
        !showCreateForm && (
          <div style={{ color: color.text, opacity: 0.7, textAlign: 'center', padding: space(3) }}>
            No API keys yet.
          </div>
        )
      )}
      {deleteDialog}
    </div>
  )
}

export default ApiKeysManagementClient
