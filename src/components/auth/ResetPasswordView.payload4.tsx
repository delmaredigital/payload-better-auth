'use client'

import { useRouter, useSearchParams } from '../payload4Navigation.js'
import { ResetPasswordViewBase, type ResetPasswordViewProps } from './ResetPasswordView.base.js'

export type { ResetPasswordViewProps } from './ResetPasswordView.base.js'

/** ResetPasswordView for Payload 4, in any framework it runs on. See ResetPasswordView.base.tsx. */
export function ResetPasswordView(props: ResetPasswordViewProps) {
  return <ResetPasswordViewBase {...props} router={useRouter()} searchParams={useSearchParams()} />
}

export default ResetPasswordView
