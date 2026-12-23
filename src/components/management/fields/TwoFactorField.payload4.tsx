'use client'

import { useRouter } from '../../payload4Navigation.js'
import { TwoFactorFieldBase } from './TwoFactorField.base.js'

/** TwoFactorField for Payload 4, in any framework it runs on. See TwoFactorField.base.tsx. */
export function TwoFactorField() {
  return <TwoFactorFieldBase router={useRouter()} />
}

export default TwoFactorField
