import { StrictMode, useInsertionEffect } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { renderLogin } from './_harness.js'

const ADMIN = { data: { user: { role: 'admin' } } }
const MEMBER = { data: { user: { role: 'user' } } }

afterEach(() => window.history.replaceState(null, '', '/'))

async function signIn(url: string, props = {}) {
  window.history.replaceState(null, '', url)
  const view = renderLogin({ enablePassword: true, afterLoginPath: '/admin/page-tree', ...props })
  await view.user.type(await screen.findByLabelText('Email'), 'a@b.com')
  await view.user.type(screen.getByLabelText('Password'), 'pw12345678')
  view.client.signIn.email.mockResolvedValue(ADMIN)
  view.client.getSession.mockResolvedValue(ADMIN)
  await view.user.click(screen.getByRole('button', { name: 'Sign In' }))
  await waitFor(() => expect(view.router.push).toHaveBeenCalled())
  return view.router.push.mock.calls.map(([path]) => path)
}

describe('where signing in leads', () => {
  it('goes to the page that sent people to the login', async () => {
    expect(await signIn('/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers%3Flimit%3D5')).toEqual(['/admin/collections/users?limit=5'])
  })

  it.each(['', '?redirect=%2F%2Fevil.example', '?redirect=https%3A%2F%2Fevil.example', '?redirect=%2Fadministrator'])(
    'goes to afterLoginPath for %j', async (query) => {
      expect(await signIn(`/admin/login${query}`)).toEqual(['/admin/page-tree'])
    })

  it('does the same for someone who is signed in already', async () => {
    window.history.replaceState(null, '', '/admin/login?redirect=%2Fadmin%2Fsecurity%2Fapi-keys')
    const { router } = renderLogin({ enablePassword: true }, ADMIN.data.user)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/admin/security/api-keys'))
  })

  it('works when the address changes only after the page has rendered, as in Next.js', async () => {
    const Router = ({ children }: { children: React.ReactNode }) => {
      useInsertionEffect(() => window.history.replaceState(null, '', '/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers'), [])
      return <StrictMode>{children}</StrictMode>
    }
    const { router } = renderLogin({ enablePassword: true, socialProviders: [{ id: 'github', label: 'GitHub' }] }, ADMIN.data.user, {}, Router)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/admin/collections/users'))
    expect(router.push).not.toHaveBeenCalledWith('/admin')
  })

  it('takes it along to a social provider and into a sign-in link', async () => {
    window.history.replaceState(null, '', '/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers')
    const { client, user } = renderLogin({ enablePassword: false, enableMagicLink: true, socialProviders: [{ id: 'github', label: 'GitHub' }] })
    client.signIn.social.mockResolvedValue({ data: {}, error: null })
    await user.click(await screen.findByRole('button', { name: /GitHub/ }))
    expect(client.signIn.social).toHaveBeenCalledWith(expect.objectContaining({
      callbackURL: `${window.location.origin}/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers`,
      errorCallbackURL: `${window.location.origin}/admin/login`,
    }))
    await user.type(screen.getByLabelText('Email'), 'a@b.com')
    await user.click(screen.getByRole('button', { name: 'Email me a link' }))
    expect(client.signIn.magicLink).toHaveBeenCalledWith({ email: 'a@b.com', callbackURL: '/admin/collections/users' })
  })
})

it('shows the form while it looks for a session', () => {
  renderLogin({ enablePassword: true })
  // Right away, before the answer
  expect(screen.getByLabelText('Email')).toBeInTheDocument()
})

describe('an account without access to the admin panel', () => {
  it('is told that it was created, and who has to give it access', async () => {
    const { client, user } = renderLogin({ enablePassword: true, enableSignUp: true })
    await user.click(await screen.findByRole('button', { name: 'Create account' }))
    for (const [label, value] of [['Name', 'New'], ['Email', 'new@b.com'], ['Password', 'pw12345678'], ['Confirm Password', 'pw12345678']]) {
      await user.type(screen.getByLabelText(label), value)
    }
    client.signUp.email.mockResolvedValue(MEMBER)
    client.getSession.mockResolvedValue(MEMBER)
    await user.click(screen.getByRole('button', { name: 'Create Account' }))

    expect(await screen.findByRole('heading', { name: 'Account Created' })).toBeInTheDocument()
    expect(screen.getByText(/administrator has to give you access/i)).toBeInTheDocument()
    expect(screen.queryByText('Access Denied')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Back to login' }))
    expect(client.signOut).toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Sign In' })).toBeInTheDocument()
  })

  it('is refused when it comes back', async () => {
    renderLogin({ enablePassword: true }, MEMBER.data.user)
    expect(await screen.findByText('Access Denied')).toBeInTheDocument()
  })
})
