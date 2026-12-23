'use client'

import { useRouter } from 'next/navigation.js'
import { TwoFactorVerifyViewBase, type TwoFactorVerifyViewProps } from './TwoFactorVerifyView.base.js'

export type { TwoFactorVerifyViewProps } from './TwoFactorVerifyView.base.js'

/** TwoFactorVerifyView for Next.js, on both Payload majors. See TwoFactorVerifyView.base.tsx. */
export function TwoFactorVerifyView(props: TwoFactorVerifyViewProps) {
  return <TwoFactorVerifyViewBase {...props} router={useRouter()} />
}

export default TwoFactorVerifyView
