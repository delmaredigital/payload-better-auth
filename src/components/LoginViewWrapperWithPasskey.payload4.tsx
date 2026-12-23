import type { AdminViewProps } from 'payload'
import { resolveLoginViewProps } from './loginViewProps.js'
import { PasskeyLoginView } from './PasskeyLoginView.payload4.js'

/** LoginViewWrapperWithPasskey for Payload 4, in any framework it runs on. See LoginViewWrapperWithPasskey.tsx. */
export async function LoginViewWrapperWithPasskey({ initPageResult }: AdminViewProps) {
  const { payload } = initPageResult.req
  return <PasskeyLoginView {...(await resolveLoginViewProps(payload))} />
}

export default LoginViewWrapperWithPasskey
