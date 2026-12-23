'use client'

import { useRouter } from 'next/navigation.js'
import { BeforeLoginBase, type BeforeLoginProps } from './BeforeLogin.base.js'

export type { BeforeLoginProps } from './BeforeLogin.base.js'

/** BeforeLogin for Next.js, on both Payload majors. See BeforeLogin.base.tsx. */
export function BeforeLogin(props: BeforeLoginProps = {}) {
  return <BeforeLoginBase {...props} router={useRouter()} />
}

export default BeforeLogin
