// @ts-ignore -- only Payload 3 has this entry; see TwoFactorView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import { redirect } from 'next/navigation.js'
import type { AdminTemplate } from './adminTemplate.js'
import { renderTwoFactorView, type TwoFactorViewProps } from './TwoFactorView.base.js'

export async function TwoFactorView(props: TwoFactorViewProps) {
  return renderTwoFactorView(props, DefaultTemplate as unknown as AdminTemplate, redirect)
}

export default TwoFactorView
