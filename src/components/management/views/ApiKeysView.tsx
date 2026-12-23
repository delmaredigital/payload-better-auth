// @ts-ignore -- only Payload 3 has this entry; see ApiKeysView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import type { AdminTemplate } from './adminTemplate.js'
import { renderApiKeysView, type ApiKeysViewProps } from './ApiKeysView.base.js'

export async function ApiKeysView(props: ApiKeysViewProps) {
  return renderApiKeysView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default ApiKeysView
