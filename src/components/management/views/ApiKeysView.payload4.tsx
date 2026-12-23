// @ts-ignore -- only Payload 4 exports it here; see ApiKeysView.tsx
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import type { AdminTemplate } from './adminTemplate.js'
import { renderApiKeysView, type ApiKeysViewProps } from './ApiKeysView.base.js'

export async function ApiKeysView(props: ApiKeysViewProps) {
  return renderApiKeysView(props, DefaultTemplate as unknown as AdminTemplate)
}

export default ApiKeysView
