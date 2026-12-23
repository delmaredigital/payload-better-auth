// @ts-ignore -- only Payload 3 has this entry; see PasskeysView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import type { AdminTemplate } from './adminTemplate.js'
import { renderPasskeysView, type PasskeysViewProps } from './PasskeysView.base.js'

export async function PasskeysView(props: PasskeysViewProps) {
  return renderPasskeysView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default PasskeysView
