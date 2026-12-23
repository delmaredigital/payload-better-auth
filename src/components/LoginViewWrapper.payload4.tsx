import { LoginView } from './LoginView.payload4.js'
import { resolveLoginViewProps, type LoginViewWrapperProps } from './loginViewProps.js'

/** LoginViewWrapper for Payload 4, in any framework it runs on. See LoginViewWrapper.tsx. */
export async function LoginViewWrapper({ initPageResult }: LoginViewWrapperProps) {
  const { payload } = initPageResult.req
  return <LoginView {...(await resolveLoginViewProps(payload))} />
}

export default LoginViewWrapper
