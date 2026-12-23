import type { AdminViewProps } from 'payload'
import { TwoFactorManagementClient } from '../TwoFactorManagementClient.js'
import { renderSecurityView } from './securityView.js'

type TwoFactorViewProps = AdminViewProps

/** Two-factor management view for Payload's admin panel. People manage their own account here. */
export async function TwoFactorView(props: TwoFactorViewProps) {
  return renderSecurityView(props, () => <TwoFactorManagementClient />, { ownAccount: true })
}

export default TwoFactorView
