// @ts-ignore -- only Payload 3 has this entry; see TwoFactorView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import type { AdminTemplate } from './adminTemplate.js'
import { renderTwoFactorView, type TwoFactorViewProps } from './TwoFactorView.base.js'

export async function TwoFactorView(props: TwoFactorViewProps) {
  return renderTwoFactorView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default TwoFactorView
