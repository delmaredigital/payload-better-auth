import type { AdminViewProps } from 'payload'
import type { AdminTemplate } from './adminTemplate.js'
import { PasskeysManagementClient } from '../PasskeysManagementClient.js'
import { renderSecurityView, type Redirect } from './securityView.js'

export type PasskeysViewProps = AdminViewProps

/** Passkeys management view for Payload's admin panel. People manage their own account here. */
export async function renderPasskeysView(props: PasskeysViewProps, DefaultTemplate: AdminTemplate, redirect: Redirect) {
  return renderSecurityView(props, DefaultTemplate, redirect, () => <PasskeysManagementClient />, { title: 'Passkeys', ownAccount: true })
}
