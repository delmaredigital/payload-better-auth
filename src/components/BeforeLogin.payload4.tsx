'use client'

import { useRouter } from './payload4Navigation.js'
import { BeforeLoginBase, type BeforeLoginProps } from './BeforeLogin.base.js'

export type { BeforeLoginProps } from './BeforeLogin.base.js'

/** BeforeLogin for Payload 4, in any framework it runs on. See BeforeLogin.base.tsx. */
export function BeforeLogin(props: BeforeLoginProps = {}) {
  return <BeforeLoginBase {...props} router={useRouter()} />
}

export default BeforeLogin
