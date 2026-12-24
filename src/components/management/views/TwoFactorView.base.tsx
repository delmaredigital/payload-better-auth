import type { AdminViewProps } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { TwoFactorManagementClient } from '../TwoFactorManagementClient.js'
import { renderSecurityView, type Redirect } from './securityView.js'

export type TwoFactorViewProps = AdminViewProps

/** Two-factor management view for Payload's admin panel. People manage their own account here. */
export async function renderTwoFactorView(props: TwoFactorViewProps, DefaultTemplate: AdminTemplate, redirect: Redirect) {
  return renderSecurityView(props, DefaultTemplate, redirect, () => <TwoFactorManagementClient />, { title: 'Two-Factor Authentication', ownAccount: true })
}
