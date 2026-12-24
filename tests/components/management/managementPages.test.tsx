import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const modal = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('@payloadcms/ui', async () => {
  const { useState } = await import('react')
  return {
    useConfig: () => ({ config: { routes: { admin: '/admin', api: '/api' } } }),
    useModal: () => ({ openModal: modal.open }),
    Banner: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
    Button: ({ children, onClick, disabled, 'aria-label': label }: React.ComponentProps<'button'>) =>
      <button type="button" aria-label={label} onClick={onClick} disabled={disabled}>{children}</button>,
    // Payload shows it once `openModal` is called with its slug
    ConfirmationModal: ({ heading, body, confirmLabel, onConfirm, modalSlug }: Record<string, any>) => {
      const [open, setOpen] = useState(false)
      modal.open.mockImplementation((slug: string) => slug === modalSlug && setOpen(true))
      return open && <div role="dialog" aria-label={heading}>{body}<button onClick={() => void onConfirm()}>{confirmLabel}</button></div>
    },
  }
})

import { ApiKeysManagementClient } from '../../../src/components/management/ApiKeysManagementClient.js'
import { permissionGroups } from '../../../src/components/management/KeyPermissions.js'
import { PasskeysManagementClient } from '../../../src/components/management/PasskeysManagementClient.js'
import { TwoFactorManagementClient } from '../../../src/components/management/TwoFactorManagementClient.js'

const permissions = ['Pages', 'Posts', 'Media', 'Users', 'Forms'].map((label) => ({ label, slug: label.toLowerCase(), actions: ['read', 'write'] }))
const ok = (data: unknown) => vi.fn(async (..._args: any[]): Promise<{ data: any; error: any }> => ({ data, error: null }))

beforeEach(() => vi.stubGlobal('confirm', vi.fn(() => { throw new Error("the browser's own pop-up") })))

describe('the API keys page', () => {
  const key = (name: string, more = {}) => ({ id: name, name, start: 'abc', createdAt: '2026-12-01T12:00:00Z', ...more })
  function open(keys: object[] = []) {
    const apiKey = { list: ok({ apiKeys: keys }), create: ok({ key: 'the-secret' }), delete: ok({}) }
    render(<ApiKeysManagementClient authClient={{ apiKey }} permissions={permissions} />)
    return { apiKey, user: userEvent.setup() }
  }

  it('names the new key, shows it until Done, and offers no second one meanwhile', async () => {
    const { apiKey, user } = open()
    await user.click(await screen.findByRole('button', { name: 'Create API Key' }))
    expect(screen.queryByRole('button', { name: 'Create API Key' })).toBeNull()
    await user.type(screen.getByLabelText('Name'), 'Website sync')
    await user.selectOptions(screen.getByLabelText('Expires after'), '90 days')
    await user.click(screen.getByLabelText('Write Posts'))
    await user.click(screen.getByLabelText('Read everything'))
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByText('Key for "Website sync"')).toBeInTheDocument()
    expect(apiKey.create).toHaveBeenCalledWith({
      name: 'Website sync',
      expiresIn: 90 * 24 * 60 * 60,
      permissions: { pages: ['read'], posts: ['read', 'write'], media: ['read'], users: ['read'], forms: ['read'] },
    })
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('button', { name: 'Copied!' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create API Key' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText('the-secret')).toBeNull()
    expect(screen.getByRole('button', { name: 'Create API Key' })).toBeInTheDocument()
  })

  it('says that a key never expires, unless it does', async () => {
    const { apiKey, user } = open([key('Old'), key('Short', { expiresAt: '2999-01-02T12:00:00Z' }), key('Gone', { expiresAt: '2020-01-02T12:00:00Z' })])
    expect(await screen.findByText('Never expires')).toBeInTheDocument()
    expect(screen.getByText(/^Expires .*2999/)).toBeInTheDocument()
    expect(screen.getByText(/^Expired .*2020/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Create API Key' }))
    expect(screen.getByLabelText('Expires after')).toHaveDisplayValue('Never')
    await user.type(screen.getByLabelText('Name'), 'x')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(apiKey.create).toHaveBeenCalledWith({ name: 'x' }))
  })

  it("shows the server's reason next to the button, and keeps what was typed", async () => {
    const { apiKey, user } = open()
    apiKey.create.mockResolvedValue({ data: null, error: { code: 'INVALID_NAME_LENGTH', message: 'The name length is either too large or too small.' } })
    await user.click(await screen.findByRole('button', { name: 'Create API Key' }))
    await user.type(screen.getByLabelText('Name'), 'A long name')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    const form = screen.getByRole('form', { name: 'Create API key' })
    expect(await within(form).findByRole('alert')).toHaveTextContent('This name is too long')
    apiKey.create.mockResolvedValue({ data: null, error: { message: 'Something else' } })
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Something else'))
    expect(screen.getByLabelText('Name')).toHaveValue('A long name')
  })

  it('asks by name before it deletes', async () => {
    const { apiKey, user } = open([key('Website sync'), key('Reports')])
    await user.click(await screen.findByRole('button', { name: 'Delete Reports' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete "Reports"?' })
    expect(apiKey.delete).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Reports' })).toBeNull())
    expect(apiKey.delete).toHaveBeenCalledWith({ keyId: 'Reports' })
    expect(screen.getByText('Website sync')).toBeInTheDocument()
  })

  it('keeps the list on screen while it loads again', async () => {
    const { apiKey, user } = open([key('Reports')])
    await screen.findByText('Reports')
    apiKey.list.mockReturnValue(new Promise(() => {}))
    await user.click(screen.getByRole('button', { name: 'Create API Key' }))
    await user.type(screen.getByLabelText('Name'), 'x')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await screen.findByText('Key for "x"')
    expect(screen.getByText('Reports')).toBeInTheDocument()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sums up what a key may do in a line or two', async () => {
    const all = Object.fromEntries(permissions.map(({ slug }) => [slug, ['read', 'write']]))
    open([key('All', { permissions: all }), key('Some', { permissions: { ...all, pages: [], forms: ['read'], jobs: ['read'] } }), key('None', { permissions: null })])
    expect(await screen.findByText('Read and write: all collections')).toBeInTheDocument()
    expect(screen.getByText('Read and write: Posts, Media, Users')).toBeInTheDocument()
    expect(screen.getByText('Read: Forms, jobs')).toBeInTheDocument()
    expect(screen.getByText('No permissions')).toBeInTheDocument()
  })
})

it('groups permissions without losing any, also those of keys made elsewhere', () => {
  expect(permissionGroups({ pages: ['read'], posts: ['create'], media: ['read', 'delete'], users: [], forms: ['export'] }, permissions)).toEqual([
    { action: 'Read', names: ['Pages'], all: false },
    { action: 'Write', names: ['Posts'], all: false },
    { action: 'Read and write', names: ['Media'], all: false },
    { action: 'Export', names: ['Forms'], all: false },
  ])
})

describe('two-factor authentication on the page of a user', () => {
  function open(twoFactorEnabled: boolean) {
    const twoFactor = {
      enable: ok({ method: 'totp', totpURI: 'otpauth://totp/x?secret=ABC234', backupCodes: ['one-1', 'two-2'] }),
      disable: ok({}),
      verifyTotp: ok({}),
    }
    const onComplete = vi.fn()
    render(<TwoFactorManagementClient authClient={{ getSession: ok({ user: { twoFactorEnabled } }), twoFactor }} onComplete={onComplete} />)
    return { twoFactor, onComplete, user: userEvent.setup() }
  }

  it('has a heading, and can be left before it is turned on', async () => {
    const { twoFactor, onComplete, user } = open(false)
    expect(screen.getByRole('region', { name: 'Two-Factor Authentication' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Turn On' }))
    await user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    expect(await screen.findByLabelText(/6-digit code/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Off')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Turn On' }))
    await user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    await user.type(await screen.findByLabelText(/6-digit code/), '123456')
    await user.click(screen.getByRole('button', { name: 'Turn On' }))
    expect(twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456' })
    expect(await screen.findByText('two-2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: "I've Saved My Codes" }))
    expect(screen.getByText('On')).toBeInTheDocument()
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('is turned off with the password, without another question', async () => {
    const { twoFactor, user } = open(true)
    await user.click(await screen.findByRole('button', { name: 'Turn Off' }))
    await user.type(screen.getByLabelText(/your password/i), 'pw')
    await user.click(screen.getByRole('button', { name: 'Turn Off' }))
    expect(twoFactor.disable).toHaveBeenCalledWith({ password: 'pw' })
    expect(await screen.findByText('Off')).toBeInTheDocument()
  })
})

it('asks for a passkey by its name before it deletes it', async () => {
  const passkey = { listUserPasskeys: ok([{ id: '1', name: 'MacBook', createdAt: '2026-12-01' }, { id: '2', name: null, createdAt: '2026-12-01' }]), deletePasskey: ok({}) }
  render(<PasskeysManagementClient authClient={{ passkey }} />)
  const user = userEvent.setup()
  expect(screen.getByRole('region', { name: 'Passkeys' })).toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: 'Delete MacBook' }))
  await user.click(within(screen.getByRole('dialog', { name: 'Delete "MacBook"?' })).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByText('MacBook')).toBeNull())
  expect(passkey.deletePasskey).toHaveBeenCalledWith({ id: '1' })
})
