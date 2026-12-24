import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onPayload4 } from '../setup/major.js'

// Regression: the view used to re-derive the token from useSearchParams() in
// the same effect that strips it from the URL. Next mirrors replaceState into
// its router state, useSearchParams() re-renders empty, the effect re-runs and
// flags a VALID link as invalid. The token must be captured once, before the
// strip, and never re-derived.

const push = vi.fn()
const refresh = vi.fn()
const { adminRoute, searchParamsRef } = vi.hoisted(() => ({
  adminRoute: { current: '/admin' },
  searchParamsRef: { current: new URLSearchParams() },
}))

vi.mock('next/navigation.js', () => ({
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => searchParamsRef.current,
}))
vi.mock('@payloadcms/ui', () => ({
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => searchParamsRef.current,
  useConfig: () => ({ config: { routes: { admin: adminRoute.current, api: '/api' } } }),
}))

// Each major is tested with its own version.
const { ResetPasswordView } = onPayload4
  ? await import('../../src/components/auth/ResetPasswordView.payload4.js')
  : await import('../../src/components/auth/ResetPasswordView.js')

const INVALID_TOKEN_MESSAGE = /this link is not valid/i

function setUrl(path: string) {
  window.history.replaceState(null, '', path)
}

beforeEach(() => {
  push.mockClear()
  refresh.mockClear()
})

afterEach(() => {
  setUrl('/')
})

describe('ResetPasswordView token handling', () => {
  it('keeps the captured token when searchParams empties after the URL strip', async () => {
    searchParamsRef.current = new URLSearchParams('token=abc123')
    setUrl('/admin/reset-password?token=abc123')

    const { rerender } = render(<ResetPasswordView />)

    // The strip ran on mount...
    await waitFor(() => {
      expect(window.location.search).not.toContain('token')
    })

    // ...and Next mirrors it into router state: the component re-renders with
    // empty searchParams. That re-render must NOT produce the error.
    searchParamsRef.current = new URLSearchParams()
    rerender(<ResetPasswordView />)

    expect(screen.queryByText(INVALID_TOKEN_MESSAGE)).toBeNull()
    expect(screen.getByRole('button', { name: /reset password/i })).toBeEnabled()
  })

  it('preserves the rest of the query string when stripping the token', async () => {
    searchParamsRef.current = new URLSearchParams('token=abc123&callbackURL=/admin')
    setUrl('/admin/reset-password?token=abc123&callbackURL=/admin')

    render(<ResetPasswordView />)

    await waitFor(() => {
      expect(window.location.search).not.toContain('token=')
    })
    expect(window.location.search).toContain('callbackURL=')
  })

  it('shows the error when the link really has no token', () => {
    searchParamsRef.current = new URLSearchParams()
    setUrl('/admin/reset-password')

    render(<ResetPasswordView />)

    expect(screen.getByText(INVALID_TOKEN_MESSAGE)).toBeInTheDocument()
    // Nothing to fill in, since it could not be saved, but a way to a new link
    expect(screen.queryByLabelText(/password/i)).toBeNull()
    expect(screen.getByRole('link', { name: /back to login/i })).toHaveAttribute('href', '/admin/login')
  })

  it.each([
    ['/admin', undefined, '/admin/login'],
    // `//login` would be another site
    ['/', undefined, '/login'],
    ['/admin', '/account/sign-in', '/account/sign-in'],
  ])('leads back to the right login (admin panel at %s, afterResetPath %s)', async (admin, afterResetPath, expected) => {
    adminRoute.current = admin
    try {
      for (const query of ['', 'token=abc123']) {
        searchParamsRef.current = new URLSearchParams(query)
        setUrl(`/reset?${query}`)
        const { unmount } = render(<ResetPasswordView afterResetPath={afterResetPath} />)
        expect(screen.getByRole('link', { name: /back to login/i })).toHaveAttribute('href', expected)
        unmount()
      }
    } finally {
      adminRoute.current = '/admin'
    }
  })

  it('submits the captured token even after the URL was cleaned', async () => {
    searchParamsRef.current = new URLSearchParams('token=abc123')
    setUrl('/admin/reset-password?token=abc123')
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    render(<ResetPasswordView />)

    await user.type(screen.getByLabelText(/new password/i), 'longenoughpw')
    await user.type(screen.getByLabelText(/confirm password/i), 'longenoughpw')
    await user.click(screen.getByRole('button', { name: /reset password/i }))

    await waitFor(() => {
      expect(screen.getByText(/password reset!/i)).toBeInTheDocument()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/reset-password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ token: 'abc123', newPassword: 'longenoughpw' }),
      })
    )

    vi.unstubAllGlobals()
  })
})
