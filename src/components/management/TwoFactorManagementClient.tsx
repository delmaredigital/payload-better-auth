'use client'

import { useState, useEffect, useId, useRef, type CSSProperties } from 'react'
import { Button, Banner } from '@payloadcms/ui'
import { QRCodeSVG } from 'qrcode.react'
import {
  createPayloadAuthClient,
} from '../../exports/client.js'
import { useAuthClientBaseURL } from '../useAuthMountPath.js'
import { extractTotpSecret } from '../../utils/totp.js'
import { BackupCodes } from '../parts/BackupCodes.js'
import { Section } from '../parts/Section.js'
import { bannerDanger, buttonSmall, color, font, radius, space } from '../theme.js'

const inputStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  padding: space(0.5),
  marginBottom: space(0.5),
  background: color.inputBg,
  border: `1px solid ${color.inputBorderField}`,
  borderRadius: radius.small,
  color: color.text,
  fontSize: font.body,
  boxSizing: 'border-box',
}
const labelStyle: CSSProperties = { display: 'block', marginBottom: space(0.25), color: color.text }

/**
 * Backup codes that people have not saved yet, by user, and the secret for their app until a
 * code from it was accepted. They exist nowhere else, so they outlive this component: someone
 * who follows a link in the admin panel finds them again when they come back. A reload loses
 * them, and the browser asks before one.
 */
const unsaved = new Map<string, { codes: string[]; totpUri?: string }>()

export type TwoFactorManagementClientProps = {
  /** Optional pre-configured auth client */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  authClient?: any
  /** Page title. Default: 'Two-Factor Authentication' */
  title?: string
  /** Called after 2FA is enabled, once the backup codes are saved, or disabled. */
  onComplete?: () => void | Promise<void>
  /**
   * Called as soon as 2FA is on, while the backup codes are still on screen. Use it to
   * refresh a form that shows the user, and keep this component where it is.
   */
  onEnabled?: () => void | Promise<void>
}

/**
 * Client component for two-factor authentication management.
 * Shows 2FA status and allows enabling/disabling.
 */
export function TwoFactorManagementClient({
  authClient: providedClient,
  title = 'Two-Factor Authentication',
  onComplete,
  onEnabled,
}: TwoFactorManagementClientProps = {}) {
  const [isEnabled, setIsEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState<'status' | 'password' | 'setup' | 'verify' | 'backup'>('status')
  const [totpUri, setTotpUri] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [verificationCode, setVerificationCode] = useState('')
  const [password, setPassword] = useState('')
  const [passwordAction, setPasswordAction] = useState<'enable' | 'disable'>('enable')
  const [actionLoading, setActionLoading] = useState(false)
  const busy = useRef(false)
  const userId = useRef('')
  const id = useId()

  // Full mount URL (origin + routes.api + authBasePath) so the client works
  // when Payload's API route isn't '/api'. createPayloadAuthClient keeps its
  // documented default (origin → '/api/auth') when this is undefined (SSR).
  const authBaseURL = useAuthClientBaseURL()
  const getClient = () =>
    providedClient ?? createPayloadAuthClient(authBaseURL ? { baseURL: authBaseURL } : undefined)

  useEffect(() => {
    let ignore = false
    checkStatus(() => !ignore)
    return () => {
      ignore = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Who is signed in, and whether the server asks them for a code. Never from the cookie, which can be behind. */
  async function readSession() {
    const { data, error: failure } = await getClient().getSession({ query: { disableCookieCache: true } })
    if (failure) throw failure
    const user = data?.user as { id?: unknown; twoFactorEnabled?: boolean } | undefined
    userId.current = String(user?.id)
    return user?.twoFactorEnabled ?? false
  }

  // `isActive` guards against setState after unmount and StrictMode double-run.
  async function checkStatus(isActive: () => boolean = () => true) {
    setLoading(true)
    try {
      const on = await readSession()
      if (!isActive()) return
      setIsEnabled(on)
      // They left before they had saved their codes
      const left = on && unsaved.get(userId.current)
      if (left) {
        setBackupCodes(left.codes)
        showApp(left.totpUri)
        setStep('backup')
      }
    } catch {
      if (isActive()) setError('Could not find out whether this is on. Reload the page to try again.')
    } finally {
      if (isActive()) setLoading(false)
    }
  }

  /**
   * Runs one request at a time. The ref is there because two presses of Enter come before
   * React has disabled anything.
   */
  async function run(action: () => Promise<void>) {
    if (busy.current) return
    busy.current = true
    setActionLoading(true)
    setError(null)
    try {
      await action()
    } finally {
      busy.current = false
      setActionLoading(false)
    }
  }

  /** What the authenticator app needs. The secret is only carried inside the URI. */
  function showApp(uri: string | undefined) {
    setTotpUri(uri ?? null)
    setSecret(uri ? extractTotpSecret(uri) : null)
  }

  /** The server asks for a code from now on, so the way in without the app has to be on screen. */
  function showBackupCodes({ verified }: { verified: boolean }) {
    setIsEnabled(true)
    setVerificationCode('')
    if (backupCodes.length > 0) {
      if (verified) {
        showApp(undefined)
        unsaved.set(userId.current, { codes: backupCodes })
      }
      setStep('backup')
      onEnabled?.()
    } else {
      setStep('status')
      onEnabled?.()
      onComplete?.()
    }
  }

  function askForPassword(action: 'enable' | 'disable') {
    setPasswordAction(action)
    setStep('password')
    setPassword('')
    setError(null)
  }

  function handlePasswordContinue() {
    if (!password) return
    void run(passwordAction === 'disable' ? disable : enable)
  }

  async function enable() {
    try {
      // Better Auth 1.7 made the response a discriminated union on `method`;
      // `totp` is still the default, but ask for it explicitly so this stays
      // pinned to the authenticator-app flow this UI actually renders.
      const result = await getClient().twoFactor.enable({ password, method: 'totp' })

      if (result.error) {
        setError(result.error.message ?? 'Could not turn it on')
      } else if (result.data) {
        if (result.data.method !== 'totp') {
          setError('Unexpected two-factor method returned by the server.')
          return
        }
        const codes: string[] = result.data.backupCodes ?? []
        if (codes.length > 0) unsaved.set(userId.current, { codes, totpUri: result.data.totpURI })
        showApp(result.data.totpURI)
        setBackupCodes(codes)
        setPassword('') // Clear password
        // With `skipVerificationOnEnable` it is on already, and the answer doesn't say so
        if (await readSession().catch(() => false)) {
          setIsEnabled(true)
          setStep('backup')
          onEnabled?.()
        } else {
          setStep('setup')
        }
      }
    } catch {
      setError('Could not turn it on. Please try again.')
    }
  }

  async function verify() {
    try {
      const result = await getClient().twoFactor.verifyTotp({ code: verificationCode })
      if (result.error) setError(result.error.message ?? 'Invalid verification code')
      else showBackupCodes({ verified: true })
    } catch {
      // The answer got lost, not necessarily the request
      if (await readSession().catch(() => false)) showBackupCodes({ verified: true })
      else setError('Could not check the code. Please try again.')
    }
  }

  function handleVerify() {
    if (verificationCode.length === 6) void run(verify)
  }

  async function disable() {
    try {
      // Better Auth's /two-factor/disable requires the account password.
      const result = await getClient().twoFactor.disable({ password })

      if (result.error) {
        setError(result.error.message ?? 'Could not turn it off')
      } else {
        unsaved.delete(userId.current)
        setIsEnabled(false)
        setPassword('')
        setStep('status')
        onComplete?.()
      }
    } catch {
      setError('Could not turn it off. Please try again.')
    }
  }

  function handleCancel() {
    if (step !== 'setup') {
      if (busy.current) return
      setStep('status')
      setError(null)
      setPassword('')
      return
    }
    void run(async () => {
      // Only say that it is off if it is
      let on: boolean
      try {
        on = await readSession()
      } catch {
        setError('Could not find out whether this is on already. Please try again.')
        return
      }
      if (on) return showBackupCodes({ verified: false })
      unsaved.delete(userId.current)
      setStep('status')
      setVerificationCode('')
      showApp(undefined)
      setBackupCodes([])
    })
  }

  function handleBackupContinue() {
    unsaved.delete(userId.current)
    setStep('status')
    showApp(undefined)
    setBackupCodes([])
    onComplete?.()
  }

  const isVerifying = step === 'setup' && actionLoading
  const losesCodes = isVerifying || step === 'backup'
  useEffect(() => {
    if (!losesCodes) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [losesCodes])

  const cancelButton = (
    <Button buttonStyle="secondary" size={buttonSmall} margin={false} onClick={handleCancel} disabled={actionLoading}>
      Cancel
    </Button>
  )
  const buttons: CSSProperties = { display: 'flex', gap: space(0.5) }
  const appSetup = totpUri && (
    <>
      <p style={{ margin: `0 0 ${space(0.5)}`, color: color.text }}>Scan this with your authenticator app:</p>

      {/*
        QR rendered client-side as inline SVG. The TOTP URI contains the
        shared secret and must never leave the browser.
      */}
      <QRCodeSVG
        value={totpUri}
        size={200}
        marginSize={2}
        title="QR code for authenticator app"
        style={{
          display: 'block',
          border: `1px solid ${color.borderField}`,
          borderRadius: radius.small,
          marginBottom: space(0.5),
        }}
      />

      {secret && (
        <p style={{ margin: `0 0 ${space()}`, color: color.text }}>
          Or type this code into the app:{' '}
          <code style={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{secret}</code>
        </p>
      )}
    </>
  )

  return (
    <Section
      className="two-factor-management"
      title={title}
      state={loading ? '' : isEnabled ? 'On' : 'Off'}
      action={
        step === 'status' && !loading && (
          <Button
            buttonStyle="secondary"
            size={buttonSmall}
            margin={false}
            onClick={() => askForPassword(isEnabled ? 'disable' : 'enable')}
          >
            {isEnabled ? 'Turn Off' : 'Turn On'}
          </Button>
        )
      }
    >
      {error && (
        <Banner type={bannerDanger}>{error}</Banner>
      )}

      {step === 'password' && (
        <div style={{ maxWidth: '400px' }}>
          <label htmlFor={`${id}password`} style={labelStyle}>
            Your password, to turn it {passwordAction === 'disable' ? 'off' : 'on'}
          </label>
          <input
            id={`${id}password`}
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              handlePasswordContinue()
            }}
            style={inputStyle}
          />
          <div style={buttons}>
            <Button
              buttonStyle="primary"
              size={buttonSmall}
              margin={false}
              onClick={handlePasswordContinue}
              disabled={actionLoading || !password}
            >
              {passwordAction === 'disable'
                ? actionLoading ? 'Turning off...' : 'Turn Off'
                : actionLoading ? 'Checking...' : 'Continue'}
            </Button>
            {cancelButton}
          </div>
        </div>
      )}

      {step === 'setup' && (
        <div style={{ maxWidth: '400px' }}>
          {appSetup}

          <label htmlFor={`${id}code`} style={labelStyle}>The 6-digit code that the app shows</label>
          <input
            id={`${id}code`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            value={verificationCode}
            onChange={(e) =>
              setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))
            }
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              handleVerify()
            }}
            style={{ ...inputStyle, fontFamily: 'monospace', letterSpacing: '0.3em' }}
          />
          <div style={buttons}>
            <Button
              buttonStyle="primary"
              size={buttonSmall}
              margin={false}
              onClick={handleVerify}
              disabled={actionLoading || verificationCode.length !== 6}
            >
              {actionLoading ? 'Verifying...' : 'Turn On'}
            </Button>
            {cancelButton}
          </div>
        </div>
      )}

      {step === 'backup' && (
        <div style={{ maxWidth: '400px' }}>
          {/* Nobody has checked that the app works when the site turns this on without a code */}
          {appSetup}
          <p style={{ margin: `0 0 ${space(0.5)}`, color: color.text }}>
            Save these backup codes. Each signs you in once if you lose your authenticator app.
          </p>
          <BackupCodes codes={backupCodes} />
          <Button buttonStyle="primary" size={buttonSmall} margin={false} onClick={handleBackupContinue}>
            I&apos;ve Saved My Codes
          </Button>
        </div>
      )}
    </Section>
  )
}

export default TwoFactorManagementClient
