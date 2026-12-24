'use client'

import { useState, useEffect, useId, useRef } from 'react'
import { Button, Banner } from '@payloadcms/ui'
import { createAuthClient } from 'better-auth/react'
import { twoFactorClient } from 'better-auth/client/plugins'
import { useAuthClientBaseURL } from '../useAuthMountPath.js'
import { useDeleteDialog } from '../parts/DeleteDialog.js'
import { ListPlaceholder } from '../parts/ListPlaceholder.js'
import { Section } from '../parts/Section.js'
import { bannerDanger, buttonSmall, color, font, radius, space } from '../theme.js'

type PasskeyItem = {
  id: string
  name?: string | null
  credentialID?: string
  createdAt: Date
  lastUsedAt?: Date | null
}

export type PasskeysManagementClientProps = {
  /** Optional pre-configured auth client */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  authClient?: any
  /** Page title. Default: 'Passkeys' */
  title?: string
}

/**
 * Client component for passkey management.
 * Lists, registers, and deletes passkeys.
 */
export function PasskeysManagementClient({
  authClient: providedClient,
  title = 'Passkeys',
}: PasskeysManagementClientProps = {}) {
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [registering, setRegistering] = useState(false)
  const [showRegisterForm, setShowRegisterForm] = useState(false)
  const [passkeyName, setPasskeyName] = useState('')
  const id = useId()

  const authBaseURL = useAuthClientBaseURL()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const clientRef = useRef<any>(null)
  const getClient = async () => {
    if (providedClient) return providedClient
    if (clientRef.current) return clientRef.current
    const { passkeyClient } = await import('@better-auth/passkey/client')
    clientRef.current = createAuthClient({
      ...(authBaseURL ? { baseURL: authBaseURL } : {}),
      plugins: [twoFactorClient(), passkeyClient()],
    })
    return clientRef.current
  }

  useEffect(() => {
    let ignore = false
    fetchPasskeys(() => !ignore)
    return () => {
      ignore = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // `isActive` guards against setState after unmount and StrictMode double-fetch.
  async function fetchPasskeys(isActive: () => boolean = () => true) {
    setLoading(true)
    setError(null)

    try {
      const client = await getClient()
      const result = await client.passkey.listUserPasskeys()
      if (!isActive()) return

      if (result.error) {
        setError(result.error.message ?? 'Failed to load passkeys')
      } else {
        setPasskeys((result.data as PasskeyItem[]) ?? [])
      }
    } catch {
      if (isActive()) setError('Failed to load passkeys')
    } finally {
      if (isActive()) setLoading(false)
    }
  }

  async function handleRegister() {
    setRegistering(true)
    setError(null)

    try {
      const client = await getClient()
      const result = await client.passkey.addPasskey({
        name: passkeyName || undefined,
      })

      if (result.error) {
        setError(result.error.message ?? 'Failed to add the passkey')
      } else {
        setShowRegisterForm(false)
        setPasskeyName('')
        fetchPasskeys()
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') {
        setError('The passkey was not added: it was cancelled or not allowed')
      } else if (err instanceof Error && err.name === 'InvalidStateError') {
        setError('This device already has a passkey for your account')
      } else {
        setError(err instanceof Error ? err.message : 'Failed to add the passkey')
      }
    } finally {
      setRegistering(false)
    }
  }

  const { ask: askToDelete, dialog: deleteDialog } = useDeleteDialog<PasskeyItem>({
    fallbackName: 'this passkey',
    body: "You can't sign in with it anymore. The device or password manager may still show it.",
    onDelete: async (passkey) => {
      setError(null)
      try {
        const client = await getClient()
        const result = await client.passkey.deletePasskey({ id: passkey.id })
        if (result.error) {
          setError(result.error.message ?? 'Failed to delete passkey')
        } else {
          setPasskeys((prev) => prev.filter((p) => p.id !== passkey.id))
        }
      } catch {
        setError('Failed to delete passkey')
      }
    },
  })

  function formatDate(date: Date | string) {
    return new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' })
  }

  return (
    <Section
      className="passkeys-management"
      title={title}
      state="Sign in with your fingerprint, face or a security key instead of a password."
      action={
        !showRegisterForm && (
          <Button buttonStyle="secondary" size={buttonSmall} margin={false} onClick={() => setShowRegisterForm(true)}>
            Add Passkey
          </Button>
        )
      }
    >
      {error && <Banner type={bannerDanger}>{error}</Banner>}

      {showRegisterForm && (
        <div style={{ maxWidth: '400px', marginBottom: space() }}>
          <label htmlFor={`${id}name`} style={{ display: 'block', marginBottom: space(0.25), color: color.text }}>
            Name of the device (optional)
          </label>
          <input
            id={`${id}name`}
            type="text"
            autoFocus
            value={passkeyName}
            onChange={(e) => setPasskeyName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleRegister() } }}
            style={{
              width: '100%',
              padding: space(0.5),
              marginBottom: space(0.5),
              background: color.inputBg,
              border: `1px solid ${color.inputBorderField}`,
              borderRadius: radius.small,
              color: color.text,
              fontSize: font.body,
              boxSizing: 'border-box',
            }}
          />
          <div style={{ display: 'flex', gap: space(0.5) }}>
            <Button buttonStyle="primary" size={buttonSmall} margin={false} onClick={handleRegister} disabled={registering}>
              {registering ? 'Adding...' : 'Add Passkey'}
            </Button>
            <Button
              buttonStyle="secondary"
              size={buttonSmall}
              margin={false}
              onClick={() => {
                setShowRegisterForm(false)
                setError(null)
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {passkeys.length > 0 ? (
        <div
          style={{
            border: `1px solid ${color.borderField}`,
            borderRadius: radius.small,
            overflow: 'hidden',
          }}
        >
          {passkeys.map((pk, index) => (
            <div
              key={pk.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: space(),
                padding: space(0.75),
                borderTop: index > 0 ? `1px solid ${color.borderField}` : 'none',
              }}
            >
              <div style={{ minWidth: 0, color: color.textMuted[600] }}>
                <div style={{ color: color.text, fontSize: font.base, fontWeight: 500, overflowWrap: 'anywhere' }}>
                  {pk.name || 'Passkey'}
                </div>
                Added {formatDate(pk.createdAt)}
                {pk.lastUsedAt && ` • Last used ${formatDate(pk.lastUsedAt)}`}
              </div>

              <Button
                buttonStyle="secondary"
                size={buttonSmall}
                margin={false}
                aria-label={`Delete ${pk.name || 'passkey'}`}
                onClick={() => askToDelete(pk)}
              >
                Delete
              </Button>
            </div>
          ))}
        </div>
      ) : (
        loading && <ListPlaceholder label="Loading passkeys" />
      )}
      {deleteDialog}
    </Section>
  )
}

export default PasskeysManagementClient
