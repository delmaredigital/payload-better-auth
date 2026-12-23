// @ts-ignore -- only Payload 4 exports it here; see PasskeysView.tsx
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import type { AdminTemplate } from './adminTemplate.js'
import { renderPasskeysView, type PasskeysViewProps } from './PasskeysView.base.js'

export async function PasskeysView(props: PasskeysViewProps) {
  return renderPasskeysView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default PasskeysView
