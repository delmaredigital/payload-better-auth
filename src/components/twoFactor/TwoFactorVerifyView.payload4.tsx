'use client'

import { useRouter } from '../payload4Navigation.js'
import { TwoFactorVerifyViewBase, type TwoFactorVerifyViewProps } from './TwoFactorVerifyView.base.js'

export type { TwoFactorVerifyViewProps } from './TwoFactorVerifyView.base.js'

/** TwoFactorVerifyView for Payload 4, in any framework it runs on. See TwoFactorVerifyView.base.tsx. */
export function TwoFactorVerifyView(props: TwoFactorVerifyViewProps) {
  return <TwoFactorVerifyViewBase {...props} router={useRouter()} />
}

export default TwoFactorVerifyView
