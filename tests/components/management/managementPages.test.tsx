import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  /** What the server has. `enable` turns it on at once with Better Auth's `skipVerificationOnEnable`. */
  function open({ on = false, skipVerification = false, id = String(Math.random()) } = {}) {
    const server = { on }
    const answer = async (change: () => void, data: object = {}) => { change(); return { data, error: null as any } }
    const twoFactor = {
      enable: vi.fn(async (_: object) => answer(() => { if (skipVerification) server.on = true }, { method: 'totp', totpURI: 'otpauth://totp/x?secret=ABC234', backupCodes: ['one-1', 'two-2'] })),
      disable: vi.fn(async (_: object) => answer(() => { server.on = false })),
      verifyTotp: vi.fn(async (_: object) => answer(() => { server.on = true })),
      generateBackupCodes: vi.fn(async (_: object) => answer(() => {}, { status: true, backupCodes: ['new-1', 'new-2'] })),
    }
    const authClient = { getSession: vi.fn(async (_?: object) => ({ data: { user: { id, twoFactorEnabled: server.on } }, error: null })), twoFactor }
    const [onComplete, onEnabled] = [vi.fn(), vi.fn()]
    const page = () => render(<TwoFactorManagementClient authClient={authClient} onComplete={onComplete} onEnabled={onEnabled} />)
    const view = page()
    return { ...view, page, server, authClient, twoFactor, onComplete, onEnabled, user: userEvent.setup() }
  }
  type View = ReturnType<typeof open>
  const toCode = async ({ user }: View) => {
    await user.click(await screen.findByRole('button', { name: 'Turn On' }))
    await user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    return screen.findByLabelText(/6-digit code/)
  }
  /** Holds the next answer back until it is let go. */
  const hold = (call: { getMockImplementation: () => any; mockImplementationOnce: (fn: any) => unknown }) => {
    const original = call.getMockImplementation()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    call.mockImplementationOnce(async (...args: unknown[]) => { const result = await original(...args); await gate; return result })
    return async () => act(async () => { release(); await new Promise((resolve) => setTimeout(resolve)) })
  }
  const cancel = () => screen.queryByRole('button', { name: 'Cancel' })

  it('has a heading, and can be left before it is turned on', async () => {
    const view = open()
    expect(screen.getByRole('region', { name: 'Two-Factor Authentication' })).toBeInTheDocument()
    await toCode(view)
    await view.user.click(cancel()!)
    expect(await screen.findByText('Off')).toBeInTheDocument()

    await view.user.type(await toCode(view), '123456')
    await view.user.click(screen.getByRole('button', { name: 'Turn On' }))
    expect(view.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456' })
    expect(await screen.findByText('two-2')).toBeInTheDocument()
    expect(screen.getByText('On')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
    // The form around it has to hear of it now, and only it: whoever closes this on `onComplete` still needs the codes
    expect(view.onEnabled).toHaveBeenCalledTimes(1)
    expect(view.onComplete).not.toHaveBeenCalled()
    await view.user.click(screen.getByRole('button', { name: "I've Saved My Codes" }))
    expect(view.onComplete).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('two-2')).toBeNull()
  })

  it('is turned off with the password, without another question', async () => {
    const { twoFactor, user } = open({ on: true })
    await user.click(await screen.findByRole('button', { name: 'Turn Off' }))
    await user.type(screen.getByLabelText(/your password/i), 'pw')
    await user.click(screen.getByRole('button', { name: 'Turn Off' }))
    expect(twoFactor.disable).toHaveBeenCalledWith({ password: 'pw' })
    expect(await screen.findByText('Off')).toBeInTheDocument()
  })

  it('cannot be left while the code is on its way, and shows the codes when the answer comes late', async () => {
    const view = open()
    const input = await toCode(view)
    const release = hold(view.twoFactor.verifyTotp)
    await view.user.type(input, '123456{Enter}')
    expect(cancel()).toBeDisabled()
    await view.user.click(cancel()!)
    await release()
    expect(screen.getByText('one-1')).toBeInTheDocument()
    expect(screen.getByText('two-2')).toBeInTheDocument()
  })

  it('cannot be left while the password is checked or it is turned off either', async () => {
    const view = open()
    await view.user.click(await screen.findByRole('button', { name: 'Turn On' }))
    let release = hold(view.twoFactor.enable)
    await view.user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    expect(cancel()).toBeDisabled()
    await release()
    await view.user.type(await screen.findByLabelText(/6-digit code/), '123456{Enter}')
    await view.user.click(await screen.findByRole('button', { name: "I've Saved My Codes" }))
    await view.user.click(screen.getByRole('button', { name: 'Turn Off' }))
    release = hold(view.twoFactor.disable)
    await view.user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    expect(cancel()).toBeDisabled()
    await release()
    expect(screen.getByText('Off')).toBeInTheDocument()
  })

  it('sends everything once, however often it is pressed', async () => {
    const view = open()
    await view.user.click(await screen.findByRole('button', { name: 'Turn On' }))
    const password = screen.getByLabelText(/your password/i)
    const enterTwice = (input: Element) => act(() => {
      for (let i = 0; i < 2; i++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    fireEvent.change(password, { target: { value: 'pw' } })
    enterTwice(password)
    const code = await screen.findByLabelText(/6-digit code/)
    expect(view.twoFactor.enable).toHaveBeenCalledTimes(1)
    fireEvent.change(code, { target: { value: '123456' } })
    enterTwice(code)
    expect(await screen.findByText('two-2')).toBeInTheDocument()
    expect(view.twoFactor.verifyTotp).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the codes when only the answer got lost', async () => {
    const view = open()
    const input = await toCode(view)
    view.twoFactor.verifyTotp.mockImplementationOnce(async () => { view.server.on = true; throw new TypeError('Failed to fetch') })
    await view.user.type(input, '123456{Enter}')
    expect(await screen.findByText('two-2')).toBeInTheDocument()
  })

  it('makes new codes for someone who left before they had saved them', async () => {
    const view = open()
    await view.user.type(await toCode(view), '123456{Enter}')
    await screen.findByText('two-2')
    view.unmount()
    view.page()
    await view.user.click(await screen.findByRole('button', { name: 'New Backup Codes' }))
    // Nothing that belongs to an earlier visit, which could be somebody else's
    expect(screen.queryByText('two-2')).toBeNull()
    await view.user.type(screen.getByLabelText(/your password, to replace your backup codes/i), 'pw{Enter}')
    expect(view.twoFactor.generateBackupCodes).toHaveBeenCalledWith({ password: 'pw' })
    expect(await screen.findByText('new-2')).toBeInTheDocument()
    expect(screen.getByText(/Your old codes no longer work/)).toBeInTheDocument()
    await view.user.click(screen.getByRole('button', { name: "I've Saved My Codes" }))
    expect(screen.queryByText('new-2')).toBeNull()
    expect(screen.getByText('On')).toBeInTheDocument()
    expect(view.onComplete).not.toHaveBeenCalled()
  })

  it('says why there are no new codes', async () => {
    const view = open({ on: true })
    view.twoFactor.generateBackupCodes.mockResolvedValueOnce({ data: null, error: { message: 'Invalid password' } } as any)
    await view.user.click(await screen.findByRole('button', { name: 'New Backup Codes' }))
    await view.user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    expect(await screen.findByText('Invalid password')).toBeInTheDocument()
    await view.user.click(cancel()!)
    expect(screen.getByText('On')).toBeInTheDocument()
  })

  it('asks before the browser leaves while they are on screen', async () => {
    const leaves = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    const view = open()
    await view.user.type(await toCode(view), '123456')
    expect(leaves()).toBe(true)
    await view.user.keyboard('{Enter}')
    await screen.findByText('two-2')
    expect(leaves()).toBe(false)
    await view.user.click(screen.getByRole('button', { name: "I've Saved My Codes" }))
    expect(leaves()).toBe(true)
  })

  it('offers no Cancel when the site turns it on without a code, but the secret and the codes', async () => {
    const view = open({ skipVerification: true })
    await view.user.click(await screen.findByRole('button', { name: 'Turn On' }))
    await view.user.type(screen.getByLabelText(/your password/i), 'pw{Enter}')
    expect(await screen.findByText('two-2')).toBeInTheDocument()
    expect(screen.getByText('ABC234')).toBeInTheDocument()
    expect(screen.getByText('On')).toBeInTheDocument()
    expect(cancel()).toBeNull()
    expect(view.onEnabled).toHaveBeenCalledTimes(1)
  })

  it('does not say Off after Cancel when it is on', async () => {
    const view = open()
    await toCode(view)
    view.server.on = true
    await view.user.click(cancel()!)
    expect(await screen.findByText('On')).toBeInTheDocument()
    // They belong to a setup that nobody finished
    expect(screen.queryByText('two-2')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent(/turned on somewhere else/)
    expect(view.onEnabled).toHaveBeenCalledTimes(1)
  })

  it('never shows codes of a setup that was finished in another tab', async () => {
    const view = open()
    const input = await toCode(view)
    view.server.on = true
    await view.user.type(input, '123456{Enter}')
    expect(await screen.findByText('On')).toBeInTheDocument()
    expect(screen.queryByText('two-2')).toBeNull()
    expect(view.twoFactor.verifyTotp).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/turned on somewhere else/)
    expect(screen.getByRole('button', { name: 'New Backup Codes' })).toBeInTheDocument()
  })

  it('stays where it is when Cancel cannot find out', async () => {
    const view = open()
    await toCode(view)
    view.authClient.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await view.user.click(cancel()!)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByLabelText(/6-digit code/)).toBeInTheDocument()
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
