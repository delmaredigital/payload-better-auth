import type { AdminViewProps } from 'payload'
import { PasskeysManagementClient } from '../PasskeysManagementClient.js'
import { renderSecurityView } from './securityView.js'

type PasskeysViewProps = AdminViewProps

/** Passkeys management view for Payload's admin panel. People manage their own account here. */
export async function PasskeysView(props: PasskeysViewProps) {
  return renderSecurityView(props, () => <PasskeysManagementClient />, { ownAccount: true })
}

export default PasskeysView
