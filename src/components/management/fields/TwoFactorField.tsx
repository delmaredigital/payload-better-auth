'use client'

import { useRouter } from 'next/navigation.js'
import { TwoFactorFieldBase } from './TwoFactorField.base.js'

/** TwoFactorField for Next.js, on both Payload majors. See TwoFactorField.base.tsx. */
export function TwoFactorField() {
  return <TwoFactorFieldBase router={useRouter()} />
}

export default TwoFactorField
