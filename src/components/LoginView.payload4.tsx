'use client'

import { useRouter } from './payload4Navigation.js'
import { LoginViewBase, type LoginViewProps } from './LoginView.base.js'

export type { LoginViewProps } from './LoginView.base.js'

/** LoginView for Payload 4, in any framework it runs on. See LoginView.base.tsx. */
export function LoginView(props: LoginViewProps) {
  return <LoginViewBase {...props} router={useRouter()} />
}

export default LoginView
