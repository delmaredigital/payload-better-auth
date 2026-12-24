// @ts-ignore -- only Payload 3 has this entry; see PasskeysView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import { redirect } from 'next/navigation.js'
import type { AdminTemplate } from './adminTemplate.js'
import { renderPasskeysView, type PasskeysViewProps } from './PasskeysView.base.js'

export async function PasskeysView(props: PasskeysViewProps) {
  return renderPasskeysView(props, DefaultTemplate as unknown as AdminTemplate, redirect)
}

export default PasskeysView
