'use client'

import { useRouter, useSearchParams } from 'next/navigation.js'
import { ResetPasswordViewBase, type ResetPasswordViewProps } from './ResetPasswordView.base.js'

export type { ResetPasswordViewProps } from './ResetPasswordView.base.js'

/** ResetPasswordView for Next.js, on both Payload majors. See ResetPasswordView.base.tsx. */
export function ResetPasswordView(props: ResetPasswordViewProps) {
  return <ResetPasswordViewBase {...props} router={useRouter()} searchParams={useSearchParams()} />
}

export default ResetPasswordView
