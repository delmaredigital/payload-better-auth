'use client'

import { useRouter } from 'next/navigation.js'
import { LoginViewBase, type LoginViewProps } from './LoginView.base.js'

export type { LoginViewProps } from './LoginView.base.js'

/** LoginView for Next.js, on both Payload majors. See LoginView.base.tsx. */
export function LoginView(props: LoginViewProps) {
  return <LoginViewBase {...props} router={useRouter()} />
}

export default LoginView
