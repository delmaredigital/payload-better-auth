// @ts-ignore -- only Payload 4 exports it here; see TwoFactorView.tsx
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import type { AdminTemplate } from './adminTemplate.js'
import { renderTwoFactorView, type TwoFactorViewProps } from './TwoFactorView.base.js'

export async function TwoFactorView(props: TwoFactorViewProps) {
  return renderTwoFactorView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default TwoFactorView
